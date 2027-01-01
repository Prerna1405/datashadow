import { XMLParser } from 'fast-xml-parser';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream } from 'pdf-lib';
import type { MetadataField } from '../../src/types.ts';
import { cleanValueString, dedupeFields, formatDateValue } from './metadataCatalog.ts';

function extractXmpFields(pdfDoc: PDFDocument): { fields: MetadataField[]; hasRawXmp: boolean } {
  const fields: MetadataField[] = [];
  let hasRawXmp = false;

  try {
    const metaRef = pdfDoc.catalog.get(PDFName.of('Metadata'));
    if (!metaRef) return { fields, hasRawXmp: false };

    const metaObj = pdfDoc.context.lookup(metaRef);
    if (!(metaObj instanceof PDFRawStream) && !(metaObj instanceof PDFStream)) {
      return { fields, hasRawXmp: true };
    }

    hasRawXmp = true;
    const rawBytes = (metaObj as PDFRawStream).contents;
    if (!rawBytes || rawBytes.length === 0 || rawBytes.length > 512 * 1024) {
      return { fields, hasRawXmp };
    }

    const xmlText = Buffer.from(rawBytes).toString('utf8');
    if (!xmlText.includes('xmp') && !xmlText.includes('dc:')) {
      return { fields, hasRawXmp };
    }

    const parser = new XMLParser({
      ignoreAttributes: false,
      processEntities: false,
      parseTagValue: false,
      trimValues: true,
    });
    const parsed = parser.parse(xmlText);
    const rdf = parsed?.['x:xmpmeta']?.['rdf:RDF'] ?? parsed?.['rdf:RDF'];
    const descriptions = rdf?.['rdf:Description'];
    const descList = Array.isArray(descriptions)
      ? descriptions
      : descriptions
        ? [descriptions]
        : [];

    const readRdfVal = (val: unknown): string | null => {
      if (!val) return null;
      if (typeof val === 'string' || typeof val === 'number') return cleanValueString(val);
      if (typeof val === 'object') {
        const obj = val as Record<string, unknown>;
        const alt = obj['rdf:Alt'] as Record<string, unknown> | undefined;
        const seq = obj['rdf:Seq'] as Record<string, unknown> | undefined;
        const bag = obj['rdf:Bag'] as Record<string, unknown> | undefined;
        const li = alt?.['rdf:li'] ?? seq?.['rdf:li'] ?? bag?.['rdf:li'];
        if (Array.isArray(li)) {
          return cleanValueString(li.map((item) => (typeof item === 'object' ? (item as Record<string, unknown>)['#text'] : item)));
        }
        if (typeof li === 'object' && li !== null) {
          return cleanValueString((li as Record<string, unknown>)['#text']);
        }
        return cleanValueString(li ?? obj['#text']);
      }
      return null;
    };

    for (const desc of descList) {
      if (!desc || typeof desc !== 'object') continue;
      const d = desc as Record<string, unknown>;

      const creator = readRdfVal(d['dc:creator'] ?? d['@_dc:creator']);
      if (creator) {
        fields.push({
          id: 'pdf.xmp.creator',
          key: 'XMP:Creator',
          label: 'Author (XMP)',
          value: creator,
          group: 'Personal Information',
          explanation: 'Author recorded inside the embedded XMP XML metadata packet.',
          privacyRelevance: 'Medium — remains visible even if only the standard PDF Info dictionary is cleared.',
          sensitivity: 'medium',
          source: 'PDF XMP',
          removable: true,
        });
      }

      const creatorTool = readRdfVal(d['xmp:CreatorTool'] ?? d['@_xmp:CreatorTool']);
      if (creatorTool) {
        fields.push({
          id: 'pdf.xmp.creatorTool',
          key: 'XMP:CreatorTool',
          label: 'Creator Tool (XMP)',
          value: creatorTool,
          group: 'Document Information',
          explanation: 'Software recorded in the embedded XMP packet as creating the PDF.',
          privacyRelevance: 'Low — indicates the authoring application.',
          sensitivity: 'low',
          source: 'PDF XMP',
          removable: true,
        });
      }

      const producer = readRdfVal(d['pdf:Producer'] ?? d['@_pdf:Producer']);
      if (producer) {
        fields.push({
          id: 'pdf.xmp.producer',
          key: 'XMP:Producer',
          label: 'Producer (XMP)',
          value: producer,
          group: 'Document Information',
          explanation: 'PDF library or export engine recorded in the XMP packet.',
          privacyRelevance: 'Low — reveals software used to generate the PDF.',
          sensitivity: 'low',
          source: 'PDF XMP',
          removable: true,
        });
      }
    }
  } catch {
    // Non-fatal; XMP stream may be compressed or malformed
  }

  return { fields, hasRawXmp };
}

function detectEmbeddedAttachments(pdfDoc: PDFDocument): string[] {
  const names: string[] = [];
  try {
    const namesDict = pdfDoc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
    if (namesDict) {
      const embeddedFiles = namesDict.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
      if (embeddedFiles) {
        const namesArr = embeddedFiles.lookupMaybe(PDFName.of('Names'), PDFArray);
        if (namesArr) {
          for (let i = 0; i < namesArr.size(); i += 2) {
            const label = namesArr.lookup(i);
            const cleaned = label ? cleanValueString(label.toString()) : null;
            if (cleaned) names.push(cleaned.replace(/^\(|\)$/g, ''));
          }
        } else {
          names.push('Embedded file tree detected');
        }
      }
    }

    // Check page-level FileAttachment annotations
    const pages = pdfDoc.getPages();
    for (let p = 0; p < Math.min(pages.length, 50); p += 1) {
      const annots = pages[p].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!annots) continue;
      for (let j = 0; j < annots.size(); j += 1) {
        const annot = annots.lookupMaybe(j, PDFDict);
        if (!annot) continue;
        const subtype = annot.lookupMaybe(PDFName.of('Subtype'), PDFName);
        if (subtype?.decodeText() === 'FileAttachment') {
          names.push(`Page ${p + 1} attachment annotation`);
        }
      }
    }
  } catch {
    // Safe fallback
  }
  return names;
}

export async function analyzePdf(
  buffer: Buffer
): Promise<{ fields: MetadataField[]; warnings: string[] }> {
  const fields: MetadataField[] = [];
  const warnings: string[] = [];

  // Detect PDF version from header
  const headerSlice = buffer.subarray(0, 128).toString('ascii');
  const versionMatch = /%PDF-(\d+\.\d+)/.exec(headerSlice);

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(buffer, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
  } catch {
    warnings.push('Could not fully parse this PDF structure. It may be corrupted or use unsupported encryption.');
    return { fields, warnings };
  }

  if (pdfDoc.isEncrypted) {
    warnings.push(
      'This PDF is encrypted or password-protected. Some metadata may be unreadable, and metadata removal may require an unlocked copy.'
    );
  }

  const push = (field: MetadataField) => {
    if (!field.value || !field.value.trim()) return;
    fields.push(field);
  };

  // --- Standard PDF Info Dictionary ---
  const author = cleanValueString(pdfDoc.getAuthor());
  if (author) {
    push({
      id: 'pdf.author',
      key: 'Author',
      label: 'Author',
      value: author,
      group: 'Personal Information',
      explanation: 'Person or account listed as the creator of the PDF document.',
      privacyRelevance: 'Medium — directly reveals personal identity or username.',
      sensitivity: 'medium',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  const title = cleanValueString(pdfDoc.getTitle());
  if (title) {
    push({
      id: 'pdf.title',
      key: 'Title',
      label: 'Document Title',
      value: title,
      group: 'Document Information',
      explanation: 'Internal title stored inside the PDF properties (often different from the filename).',
      privacyRelevance: 'Low — can occasionally reveal draft names or internal project titles.',
      sensitivity: 'low',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  const subject = cleanValueString(pdfDoc.getSubject());
  if (subject) {
    push({
      id: 'pdf.subject',
      key: 'Subject',
      label: 'Subject',
      value: subject,
      group: 'Document Information',
      explanation: 'Subject or short summary embedded in document properties.',
      privacyRelevance: 'Low — may expose internal context or descriptions.',
      sensitivity: 'low',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  const keywords = cleanValueString(pdfDoc.getKeywords());
  if (keywords) {
    push({
      id: 'pdf.keywords',
      key: 'Keywords',
      label: 'Keywords',
      value: keywords,
      group: 'Document Information',
      explanation: 'Search tags or keywords stored inside the PDF metadata.',
      privacyRelevance: 'Low — may reveal tags or workflow categories.',
      sensitivity: 'low',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  const creator = cleanValueString(pdfDoc.getCreator());
  if (creator) {
    push({
      id: 'pdf.creator',
      key: 'Creator',
      label: 'Creator Application',
      value: creator,
      group: 'Document Information',
      explanation: 'Original application used to write the document before exporting to PDF.',
      privacyRelevance: 'Low — reveals software stack (e.g., Microsoft Word, macOS, Google Docs).',
      sensitivity: 'low',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  const producer = cleanValueString(pdfDoc.getProducer());
  if (producer) {
    push({
      id: 'pdf.producer',
      key: 'Producer',
      label: 'PDF Producer',
      value: producer,
      group: 'Document Information',
      explanation: 'Software or conversion engine that generated the PDF file.',
      privacyRelevance: 'Low — exposes PDF export software and version.',
      sensitivity: 'low',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  const creationDate = formatDateValue(pdfDoc.getCreationDate());
  if (creationDate) {
    push({
      id: 'pdf.creationDate',
      key: 'CreationDate',
      label: 'Creation Date',
      value: creationDate,
      group: 'Document Information',
      explanation: 'Date and time the PDF was originally created.',
      privacyRelevance: 'Medium — reveals document timeline or when it was exported.',
      sensitivity: 'medium',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  const modDate = formatDateValue(pdfDoc.getModificationDate());
  if (modDate) {
    push({
      id: 'pdf.modificationDate',
      key: 'ModDate',
      label: 'Modification Date',
      value: modDate,
      group: 'Document Information',
      explanation: 'Timestamp of the most recent update recorded in the PDF.',
      privacyRelevance: 'Low — shows when the PDF was last modified.',
      sensitivity: 'low',
      source: 'PDF Info Dictionary',
      removable: true,
    });
  }

  // --- XMP Metadata Stream ---
  const { fields: xmpFields, hasRawXmp } = extractXmpFields(pdfDoc);
  for (const field of xmpFields) {
    push(field);
  }
  if (hasRawXmp && xmpFields.length === 0) {
    push({
      id: 'pdf.xmp.stream',
      key: 'XMPMetadata',
      label: 'Embedded XMP Metadata Stream',
      value: 'Present',
      group: 'Document Information',
      explanation: 'An XML-based XMP metadata stream exists inside the PDF catalog.',
      privacyRelevance: 'Medium — may carry duplicated or hidden authoring history.',
      sensitivity: 'medium',
      source: 'PDF Catalog /Metadata',
      removable: true,
    });
  }

  // --- Embedded Attachments ---
  const attachments = detectEmbeddedAttachments(pdfDoc);
  if (attachments.length > 0) {
    push({
      id: 'pdf.attachments',
      key: 'EmbeddedFiles',
      label: 'Embedded Attachments',
      value: `${attachments.length} detected (${attachments.slice(0, 3).join(', ')})`,
      group: 'Personal Information',
      explanation: 'Files embedded directly inside the PDF container.',
      privacyRelevance: 'High — embedded files can hold separate documents or metadata not visible on pages.',
      sensitivity: 'high',
      source: 'PDF Catalog /Names',
      removable: true,
      removalNote: 'Removes catalog-level EmbeddedFiles entries when selected.',
    });
  }

  // --- Technical Properties ---
  push({
    id: 'pdf.pageCount',
    key: 'PageCount',
    label: 'Page Count',
    value: `${pdfDoc.getPageCount()} page${pdfDoc.getPageCount() === 1 ? '' : 's'}`,
    group: 'Technical Information',
    explanation: 'Total number of rendered pages in the document.',
    privacyRelevance: 'Low — structural document property.',
    sensitivity: 'low',
    source: 'PDF Page Tree',
    removable: false,
    removalNote: 'Structural property required to open the PDF.',
  });

  if (versionMatch?.[1]) {
    push({
      id: 'pdf.version',
      key: 'PDFVersion',
      label: 'PDF Version',
      value: `PDF ${versionMatch[1]}`,
      group: 'Technical Information',
      explanation: 'Specification version declared in the PDF file header.',
      privacyRelevance: 'Low — technical format version.',
      sensitivity: 'low',
      source: 'PDF Header',
      removable: false,
      removalNote: 'Structural format header.',
    });
  }

  if (pdfDoc.isEncrypted) {
    push({
      id: 'pdf.encrypted',
      key: 'Encrypted',
      label: 'Encryption Status',
      value: 'Encrypted',
      group: 'Technical Information',
      explanation: 'The PDF uses internal encryption flags.',
      privacyRelevance: 'Low — technical security property.',
      sensitivity: 'low',
      source: 'PDF Trailer',
      removable: false,
      removalNote: 'Encryption cannot be stripped without decryption credentials.',
    });
  }

  return {
    fields: dedupeFields(fields),
    warnings,
  };
}
