import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import sharp from 'sharp';
import type {
  CleaningDiffEntry,
  CleaningSummary,
  MetadataField,
  SupportedFileType,
} from '../../src/types.ts';
import { analyzeFileBuffer } from '../analysis/analyzer.ts';
import {
  buildCleanedFileName,
  readZipEntryTextSafe,
  safeLoadZip,
} from '../security/fileValidation.ts';

interface CleanOptions {
  buffer: Buffer;
  fileName: string;
  fileType: SupportedFileType;
  mode: 'all' | 'selected';
  selectedFields: string[];
  originalFields: MetadataField[];
  originalRiskLevel: CleaningSummary['originalRiskLevel'];
}

export interface CleanResult {
  cleanedBuffer: Buffer;
  summary: CleaningSummary;
}

// --- Lossless PNG chunk stripper ---
function stripPngMetadata(
  buffer: Buffer,
  mode: 'all' | 'selected',
  selectedSet: Set<string>
): Buffer {
  if (buffer.length < 8) return buffer;
  const parts: Buffer[] = [buffer.subarray(0, 8)];
  let offset = 8;

  const removeAllExif = mode === 'all' || selectedSet.has('png.exif') || [...selectedSet].some((id) => id.startsWith('exif.') || id.startsWith('gps.') || id.startsWith('xmp.') || id.startsWith('iptc.'));
  const removeTime = mode === 'all' || selectedSet.has('png.time') || selectedSet.has('exif.modifyDate');

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const chunkEnd = offset + 8 + length + 4;
    if (chunkEnd > buffer.length) {
      parts.push(buffer.subarray(offset));
      break;
    }

    const chunkSlice = buffer.subarray(offset, chunkEnd);
    const data = buffer.subarray(offset + 8, offset + 8 + length);

    let drop = false;
    if (type === 'eXIf' && removeAllExif) {
      drop = true;
    } else if (type === 'tIME' && removeTime) {
      drop = true;
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      if (mode === 'all') {
        drop = true;
      } else {
        const nullIdx = data.indexOf(0);
        const keyword = nullIdx > 0 ? data.subarray(0, nullIdx).toString('latin1').trim() : '';
        if (keyword && selectedSet.has(`png.text.${keyword}`)) {
          drop = true;
        }
      }
    }

    if (!drop) {
      parts.push(chunkSlice);
    }

    if (type === 'IEND') break;
    offset = chunkEnd;
  }

  return Buffer.concat(parts);
}

// --- JPEG APP1/TIFF selective IFD tag cleaner ---
const EXIF_FIELD_ID_TO_TAGS: Record<string, number[]> = {
  'exif.make': [0x010f],
  'exif.model': [0x0110],
  'exif.orientation': [0x0112],
  'exif.software': [0x0131],
  'exif.modifyDate': [0x0132],
  'exif.artist': [0x013b],
  'exif.copyright': [0x8298],
  'exif.userComment': [0x010e, 0x9286],
  'exif.dateTimeOriginal': [0x9003, 0x9004],
  'exif.ownerName': [0xa430],
  'exif.serialNumber': [0xa431, 0xa435],
  'exif.lensModel': [0xa434],
  'exif.cameraSettings': [0x829a, 0x829d, 0x8827, 0x920a],
};

function filterIfdEntries(
  tiff: Buffer,
  ifdOffset: number,
  le: boolean,
  tagsToDrop: Set<number>,
  recursiveSubIfds?: { exifTags: Set<number>; dropGps: boolean }
): void {
  const readU16 = (pos: number) => (le ? tiff.readUInt16LE(pos) : tiff.readUInt16BE(pos));
  const readU32 = (pos: number) => (le ? tiff.readUInt32LE(pos) : tiff.readUInt32BE(pos));
  const writeU16 = (pos: number, v: number) =>
    le ? tiff.writeUInt16LE(v, pos) : tiff.writeUInt16BE(v, pos);

  if (ifdOffset <= 0 || ifdOffset + 2 > tiff.length) return;
  const count = readU16(ifdOffset);
  if (ifdOffset + 2 + count * 12 > tiff.length) return;

  const keptEntries: Buffer[] = [];
  for (let i = 0; i < count; i += 1) {
    const entryStart = ifdOffset + 2 + i * 12;
    const tag = readU16(entryStart);
    const type = readU16(entryStart + 2);
    const valCount = readU32(entryStart + 4);
    const valOffset = readU32(entryStart + 8);

    // Zero out out-of-line data bytes for dropped tags so residual strings never linger in file
    if (tagsToDrop.has(tag)) {
      const unitSize =
        type === 1 || type === 2 || type === 6 || type === 7
          ? 1
          : type === 3 || type === 8
            ? 2
            : type === 4 || type === 9 || type === 11
              ? 4
              : type === 5 || type === 10 || type === 12
                ? 8
                : 0;
      const byteLen = unitSize * valCount;
      if (byteLen > 4 && valOffset + byteLen <= tiff.length) {
        tiff.fill(0, valOffset, valOffset + byteLen);
      }
      continue;
    }

    if (tag === 0x8825 && recursiveSubIfds?.dropGps) {
      // Zero out GPS IFD block entries
      if (valOffset > 0 && valOffset + 2 <= tiff.length) {
        const gpsCount = readU16(valOffset);
        const gpsEnd = Math.min(tiff.length, valOffset + 2 + gpsCount * 12 + 4);
        tiff.fill(0, valOffset, gpsEnd);
      }
      continue;
    }

    if (tag === 0x8769 && recursiveSubIfds && recursiveSubIfds.exifTags.size > 0) {
      filterIfdEntries(tiff, valOffset, le, recursiveSubIfds.exifTags);
    }

    keptEntries.push(Buffer.from(tiff.subarray(entryStart, entryStart + 12)));
  }

  if (keptEntries.length !== count) {
    const nextIfdPos = ifdOffset + 2 + count * 12;
    const nextIfdBytes =
      nextIfdPos + 4 <= tiff.length
        ? Buffer.from(tiff.subarray(nextIfdPos, nextIfdPos + 4))
        : Buffer.alloc(4);
    writeU16(ifdOffset, keptEntries.length);
    let cursor = ifdOffset + 2;
    for (const entry of keptEntries) {
      entry.copy(tiff, cursor);
      cursor += 12;
    }
    nextIfdBytes.copy(tiff, cursor);
    cursor += 4;
    if (cursor < nextIfdPos + 4 && nextIfdPos + 4 <= tiff.length) {
      tiff.fill(0, cursor, nextIfdPos + 4);
    }
  }
}

function stripJpegSegments(
  buffer: Buffer,
  mode: 'all' | 'selected',
  selectedSet: Set<string>
): Buffer {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return buffer;
  }

  const dropGps = mode === 'all' || [...selectedSet].some((id) => id.startsWith('gps.'));
  const dropXmp =
    mode === 'all' ||
    selectedSet.has('xmp.rawPacket') ||
    selectedSet.has('xmp.title') ||
    selectedSet.has('iptc.location') ||
    selectedSet.has('exif.artist') ||
    selectedSet.has('exif.copyright') ||
    selectedSet.has('exif.software') ||
    selectedSet.has('exif.userComment');
  const dropIptc =
    mode === 'all' ||
    selectedSet.has('iptc.location') ||
    selectedSet.has('exif.artist') ||
    selectedSet.has('exif.copyright') ||
    selectedSet.has('xmp.title');

  const tagsToDrop = new Set<number>();
  for (const fieldId of selectedSet) {
    const mapped = EXIF_FIELD_ID_TO_TAGS[fieldId];
    if (mapped) {
      for (const tag of mapped) tagsToDrop.add(tag);
    }
  }

  const out: Buffer[] = [buffer.subarray(0, 2)];
  let offset = 2;

  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) {
      out.push(buffer.subarray(offset));
      break;
    }

    const marker = buffer[offset + 1];
    // Start of Scan -> copy rest of image entropy data verbatim
    if (marker === 0xda) {
      out.push(buffer.subarray(offset));
      break;
    }
    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      out.push(buffer.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }

    const segLen = buffer.readUInt16BE(offset + 2);
    const segEnd = offset + 2 + segLen;
    if (segEnd > buffer.length || segLen < 2) {
      out.push(buffer.subarray(offset));
      break;
    }

    const segData = buffer.subarray(offset + 4, segEnd);

    if (mode === 'all') {
      // Strip APP1 (EXIF/XMP), APP3-APP12, APP13 (IPTC/Photoshop), COM
      const isMetadataMarker =
        marker === 0xe1 ||
        (marker >= 0xe3 && marker <= 0xed) ||
        marker === 0xfe;
      if (isMetadataMarker) {
        offset = segEnd;
        continue;
      }
      out.push(buffer.subarray(offset, segEnd));
      offset = segEnd;
      continue;
    }

    // Selective mode
    if (marker === 0xe1) {
      const isExif =
        segData.length >= 14 &&
        segData.subarray(0, 6).equals(Buffer.from('Exif\0\0', 'ascii'));
      const isXmp =
        segData.length >= 29 &&
        segData
          .subarray(0, 29)
          .equals(Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'ascii'));

      if (isXmp && dropXmp) {
        offset = segEnd;
        continue;
      }

      if (isExif && (dropGps || tagsToDrop.size > 0)) {
        const clonedSeg = Buffer.from(buffer.subarray(offset, segEnd));
        const tiff = clonedSeg.subarray(10); // 4 byte header + 6 byte "Exif\0\0"
        if (tiff.length >= 8) {
          const le = tiff[0] === 0x49 && tiff[1] === 0x49;
          const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
          if (le || be) {
            const firstIfdOffset = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
            filterIfdEntries(tiff, firstIfdOffset, le, tagsToDrop, {
              exifTags: tagsToDrop,
              dropGps,
            });
          }
        }
        out.push(clonedSeg);
        offset = segEnd;
        continue;
      }
    } else if (marker === 0xed && dropIptc) {
      offset = segEnd;
      continue;
    } else if (marker === 0xfe && selectedSet.has('exif.userComment')) {
      offset = segEnd;
      continue;
    }

    out.push(buffer.subarray(offset, segEnd));
    offset = segEnd;
  }

  return Buffer.concat(out);
}

// --- PDF Cleaner ---
async function cleanPdfBuffer(
  buffer: Buffer,
  mode: 'all' | 'selected',
  selectedSet: Set<string>,
  warnings: string[]
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.load(buffer, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  if (pdfDoc.isEncrypted) {
    warnings.push(
      'This PDF is encrypted. Output may not remove all protected metadata fields without unlocking the file first.'
    );
  }

  const infoRef = pdfDoc.context.trailerInfo.Info;
  const infoDict = infoRef ? pdfDoc.context.lookupMaybe(infoRef, PDFDict) : undefined;

  const deleteInfoKey = (fieldId: string, pdfKey: string) => {
    if (mode === 'all' || selectedSet.has(fieldId)) {
      if (infoDict) {
        infoDict.delete(PDFName.of(pdfKey));
      }
    }
  };

  deleteInfoKey('pdf.author', 'Author');
  deleteInfoKey('pdf.title', 'Title');
  deleteInfoKey('pdf.subject', 'Subject');
  deleteInfoKey('pdf.keywords', 'Keywords');
  deleteInfoKey('pdf.creator', 'Creator');
  deleteInfoKey('pdf.producer', 'Producer');
  deleteInfoKey('pdf.creationDate', 'CreationDate');
  deleteInfoKey('pdf.modificationDate', 'ModDate');

  // Remove XMP Metadata stream if requested or in full clean mode
  const shouldDropXmp =
    mode === 'all' ||
    selectedSet.has('pdf.xmp.stream') ||
    selectedSet.has('pdf.xmp.creator') ||
    selectedSet.has('pdf.xmp.creatorTool') ||
    selectedSet.has('pdf.xmp.producer') ||
    selectedSet.has('pdf.author');

  if (shouldDropXmp) {
    pdfDoc.catalog.delete(PDFName.of('Metadata'));
  }

  // Remove embedded files tree if requested
  if (mode === 'all' || selectedSet.has('pdf.attachments')) {
    const namesDict = pdfDoc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
    if (namesDict) {
      namesDict.delete(PDFName.of('EmbeddedFiles'));
    }
  }

  // Clean up empty Info dictionary reference
  if (infoDict && infoDict.keys().length === 0) {
    delete pdfDoc.context.trailerInfo.Info;
  }

  const saved = await pdfDoc.save({ useObjectStreams: false });
  return Buffer.from(saved);
}

// --- OOXML (DOCX / PPTX / XLSX) Cleaner ---
async function cleanOfficeBuffer(
  buffer: Buffer,
  fileType: Extract<SupportedFileType, 'DOCX' | 'PPTX' | 'XLSX'>,
  mode: 'all' | 'selected',
  selectedSet: Set<string>,
  warnings: string[]
): Promise<Buffer> {
  const zip = await safeLoadZip(buffer);
  const parser = new XMLParser({
    ignoreAttributes: false,
    processEntities: false,
    parseTagValue: false,
    trimValues: false,
  });
  const builder = new XMLBuilder({
    ignoreAttributes: false,
    suppressEmptyNode: true,
    format: false,
  });

  // 1. Clean docProps/core.xml
  const coreXml = await readZipEntryTextSafe(zip, 'docProps/core.xml');
  if (coreXml) {
    try {
      const parsed = parser.parse(coreXml);
      const core = parsed?.['cp:coreProperties'] ?? parsed?.coreProperties;
      if (core && typeof core === 'object') {
        const coreMap: Record<string, string> = {
          'office.creator': 'dc:creator',
          'office.lastModifiedBy': 'cp:lastModifiedBy',
          'office.title': 'dc:title',
          'office.subject': 'dc:subject',
          'office.description': 'dc:description',
          'office.keywords': 'cp:keywords',
          'office.category': 'cp:category',
          'office.created': 'dcterms:created',
          'office.modified': 'dcterms:modified',
          'office.lastPrinted': 'cp:lastPrinted',
          'office.revision': 'cp:revision',
        };
        for (const [fieldId, xmlKey] of Object.entries(coreMap)) {
          if (mode === 'all' || selectedSet.has(fieldId)) {
            delete core[xmlKey];
          }
        }
        zip.file('docProps/core.xml', builder.build(parsed));
      }
    } catch {
      warnings.push('Could not rewrite docProps/core.xml cleanly.');
    }
  }

  // 2. Clean docProps/app.xml
  const appXml = await readZipEntryTextSafe(zip, 'docProps/app.xml');
  if (appXml) {
    try {
      const parsed = parser.parse(appXml);
      const props = parsed?.Properties;
      if (props && typeof props === 'object') {
        const appMap: Record<string, string> = {
          'office.application': 'Application',
          'office.appVersion': 'AppVersion',
          'office.company': 'Company',
          'office.manager': 'Manager',
          'office.template': 'Template',
          'office.totalTime': 'TotalTime',
          'office.pages': 'Pages',
          'office.slides': 'Slides',
          'office.words': 'Words',
        };
        for (const [fieldId, xmlKey] of Object.entries(appMap)) {
          if (mode === 'all' || selectedSet.has(fieldId)) {
            delete props[xmlKey];
          }
        }
        zip.file('docProps/app.xml', builder.build(parsed));
      }
    } catch {
      warnings.push('Could not rewrite docProps/app.xml cleanly.');
    }
  }

  // 3. Remove docProps/custom.xml cleanly
  const removeCustom = mode === 'all' || selectedSet.has('office.customProperties');
  const removedParts: string[] = [];
  if (removeCustom && zip.file('docProps/custom.xml')) {
    zip.remove('docProps/custom.xml');
    removedParts.push('/docProps/custom.xml');
  }

  // 4. Remove comments if selected or in full clean mode
  if (fileType === 'DOCX' && (mode === 'all' || selectedSet.has('docx.comments'))) {
    if (zip.file('word/comments.xml')) {
      zip.remove('word/comments.xml');
      removedParts.push('/word/comments.xml');
    }
  } else if (fileType === 'PPTX' && (mode === 'all' || selectedSet.has('pptx.commentAuthors'))) {
    if (zip.file('ppt/commentAuthors.xml')) {
      zip.remove('ppt/commentAuthors.xml');
      removedParts.push('/ppt/commentAuthors.xml');
    }
    for (const name of Object.keys(zip.files)) {
      if (/^ppt\/comments\/comment\d+\.xml$/.test(name)) {
        zip.remove(name);
        removedParts.push(`/${name}`);
      }
    }
  } else if (fileType === 'XLSX' && (mode === 'all' || selectedSet.has('xlsx.comments'))) {
    for (const name of Object.keys(zip.files)) {
      if (/^xl\/(comments|threadedComments\/threadedComment)\d*\.xml$/.test(name)) {
        zip.remove(name);
        removedParts.push(`/${name}`);
      }
    }
  }

  // Clean matching entries from [Content_Types].xml and .rels files to keep package valid
  if (removedParts.length > 0) {
    const contentTypesXml = await readZipEntryTextSafe(zip, '[Content_Types].xml');
    if (contentTypesXml) {
      let updated = contentTypesXml;
      for (const part of removedParts) {
        const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        updated = updated.replace(new RegExp(`<Override[^>]*PartName="${escaped}"[^>]*/>`, 'g'), '');
      }
      zip.file('[Content_Types].xml', updated);
    }

    for (const relsName of Object.keys(zip.files).filter((n) => n.endsWith('.rels'))) {
      const relsXml = await readZipEntryTextSafe(zip, relsName);
      if (!relsXml) continue;
      let updated = relsXml;
      for (const part of removedParts) {
        const base = part.replace(/^\//, '').split('/').pop() ?? '';
        const targetNoSlash = part.replace(/^\//, '');
        if (base) {
          const escapedTarget = targetNoSlash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          updated = updated.replace(
            new RegExp(`<Relationship[^>]*Target="/?(?:${escapedTarget}|(?:\\.\\./)?(?:comments/)?${escapedBase})"[^>]*/>`, 'g'),
            ''
          );
        }
      }
      if (updated !== relsXml) {
        zip.file(relsName, updated);
      }
    }
  }

  return await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export async function cleanFileMetadata(options: CleanOptions): Promise<CleanResult> {
  const {
    buffer,
    fileName,
    fileType,
    mode,
    selectedFields,
    originalFields,
    originalRiskLevel,
  } = options;

  const selectedSet = new Set(selectedFields);
  const warnings: string[] = [];
  let cleanedBuffer: Buffer;

  if (fileType === 'JPG' || fileType === 'JPEG') {
    const hasOrientation = originalFields.some((f) => {
      if (f.id !== 'exif.orientation') return false;
      const lower = f.value.toLowerCase();
      return !f.value.startsWith('1 ') && !lower.includes('normal');
    });

    if (mode === 'all') {
      if (hasOrientation) {
        // Rotate pixels physically so orientation isn't lost when EXIF is stripped
        cleanedBuffer = await sharp(buffer, { limitInputPixels: 100_000_000 })
          .rotate()
          .jpeg({ quality: 92, mozjpeg: false })
          .toBuffer();
        warnings.push(
          'Pixels were auto-rotated upright before removing all EXIF/XMP/IPTC metadata so the photo displays correctly.'
        );
      } else {
        cleanedBuffer = stripJpegSegments(buffer, 'all', selectedSet);
      }
    } else {
      cleanedBuffer = stripJpegSegments(buffer, 'selected', selectedSet);
      if (hasOrientation && selectedSet.has('exif.orientation')) {
        cleanedBuffer = await sharp(cleanedBuffer, { limitInputPixels: 100_000_000 })
          .rotate()
          .jpeg({ quality: 92, mozjpeg: false })
          .toBuffer();
        warnings.push(
          'Pixels were auto-rotated upright so removing Orientation does not rotate the photo.'
        );
      }
    }
  } else if (fileType === 'PNG') {
    cleanedBuffer = stripPngMetadata(buffer, mode, selectedSet);
  } else if (fileType === 'TIFF') {
    if (mode === 'selected') {
      warnings.push(
        'TIFF supports full metadata stripping rather than individual field removal. All removable metadata was stripped.'
      );
    }
    cleanedBuffer = await sharp(buffer, { limitInputPixels: 100_000_000 })
      .rotate()
      .tiff()
      .toBuffer();
  } else if (fileType === 'PDF') {
    cleanedBuffer = await cleanPdfBuffer(buffer, mode, selectedSet, warnings);
  } else {
    cleanedBuffer = await cleanOfficeBuffer(buffer, fileType, mode, selectedSet, warnings);
  }

  // Re-scan cleaned output to verify exact remaining metadata
  const reScan = await analyzeFileBuffer(cleanedBuffer, fileType);

  const remainingById = new Map<string, MetadataField>();
  for (const field of reScan.fields) {
    remainingById.set(field.id.toLowerCase(), field);
  }

  const entries: CleaningDiffEntry[] = [];
  let removedCount = 0;

  for (const orig of originalFields) {
    const after = remainingById.get(orig.id.toLowerCase());
    if (!after) {
      removedCount += 1;
      entries.push({
        fieldId: orig.id,
        label: orig.label,
        group: orig.group,
        originalValue: orig.value,
        cleanedValue: null,
        status: 'removed',
      });
    } else if (after.value !== orig.value) {
      entries.push({
        fieldId: orig.id,
        label: orig.label,
        group: orig.group,
        originalValue: orig.value,
        cleanedValue: after.value,
        status: 'modified',
        note: 'Value updated during safe re-serialization.',
      });
    } else {
      entries.push({
        fieldId: orig.id,
        label: orig.label,
        group: orig.group,
        originalValue: orig.value,
        cleanedValue: after.value,
        status: 'retained',
        note:
          orig.removalNote ??
          (mode === 'selected' && !selectedSet.has(orig.id)
            ? 'Not selected for removal.'
            : 'Retained by file format structure.'),
      });
    }
  }

  const summary: CleaningSummary = {
    cleanedAt: new Date().toISOString(),
    mode,
    requestedFields: selectedFields,
    originalFileSize: buffer.length,
    cleanedFileSize: cleanedBuffer.length,
    originalFieldCount: originalFields.length,
    cleanedFieldCount: reScan.fields.length,
    removedCount,
    remainingCount: reScan.fields.length,
    originalRiskLevel,
    cleanedRiskLevel: reScan.riskLevel,
    warnings: [...warnings, ...reScan.warnings],
    entries,
    remainingFields: reScan.fields,
    cleanedFileName: buildCleanedFileName(fileName, fileType),
  };

  return { cleanedBuffer, summary };
}
