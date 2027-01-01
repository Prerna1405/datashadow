import zlib from 'node:zlib';
import exifr from 'exifr';
import sharp, { type Metadata as SharpMetadata } from 'sharp';
import type { MetadataField, SupportedFileType } from '../../src/types.ts';
import {
  cleanValueString,
  dedupeFields,
  formatDateValue,
  formatGpsCoordinate,
} from './metadataCatalog.ts';

interface PngTextEntry {
  chunkType: string;
  keyword: string;
  value: string;
}

function parsePngTextChunks(buffer: Buffer): { texts: PngTextEntry[]; hasTime: string | null; hasExif: boolean } {
  const texts: PngTextEntry[] = [];
  let hasTime: string | null = null;
  let hasExif = false;

  if (buffer.length < 8) return { texts, hasTime, hasExif };

  let offset = 8; // skip PNG signature
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;

    if (dataEnd + 4 > buffer.length) break;
    const data = buffer.subarray(dataStart, dataEnd);

    if (type === 'eXIf') {
      hasExif = true;
    } else if (type === 'tIME' && data.length === 7) {
      const year = data.readUInt16BE(0);
      const month = String(data[2]).padStart(2, '0');
      const day = String(data[3]).padStart(2, '0');
      const hour = String(data[4]).padStart(2, '0');
      const minute = String(data[5]).padStart(2, '0');
      const second = String(data[6]).padStart(2, '0');
      hasTime = `${year}-${month}-${day} ${hour}:${minute}:${second} UTC`;
    } else if (type === 'tEXt') {
      const nullIdx = data.indexOf(0);
      if (nullIdx > 0) {
        const keyword = data.subarray(0, nullIdx).toString('latin1').trim();
        const value = data.subarray(nullIdx + 1).toString('latin1').trim();
        if (keyword && value && texts.length < 40) {
          texts.push({ chunkType: 'tEXt', keyword, value: value.slice(0, 400) });
        }
      }
    } else if (type === 'zTXt') {
      const nullIdx = data.indexOf(0);
      if (nullIdx > 0 && nullIdx + 2 < data.length) {
        const keyword = data.subarray(0, nullIdx).toString('latin1').trim();
        const compressionMethod = data[nullIdx + 1];
        if (compressionMethod === 0) {
          try {
            const inflated = zlib.inflateSync(data.subarray(nullIdx + 2), { maxOutputLength: 65536 });
            const value = inflated.toString('latin1').trim();
            if (keyword && value && texts.length < 40) {
              texts.push({ chunkType: 'zTXt', keyword, value: value.slice(0, 400) });
            }
          } catch {
            // Skip malformed compressed chunk
          }
        }
      }
    } else if (type === 'iTXt') {
      const nullIdx = data.indexOf(0);
      if (nullIdx > 0 && nullIdx + 3 <= data.length) {
        const keyword = data.subarray(0, nullIdx).toString('latin1').trim();
        const compFlag = data[nullIdx + 1];
        const compMethod = data[nullIdx + 2];
        const langEnd = data.indexOf(0, nullIdx + 3);
        const transEnd = langEnd !== -1 ? data.indexOf(0, langEnd + 1) : -1;
        if (transEnd !== -1 && transEnd + 1 < data.length) {
          const textBytes = data.subarray(transEnd + 1);
          let value = '';
          try {
            value =
              compFlag === 1 && compMethod === 0
                ? zlib.inflateSync(textBytes, { maxOutputLength: 65536 }).toString('utf8').trim()
                : textBytes.toString('utf8').trim();
          } catch {
            value = '';
          }
          if (keyword && value && texts.length < 40) {
            texts.push({ chunkType: 'iTXt', keyword, value: value.slice(0, 400) });
          }
        }
      }
    }

    if (type === 'IEND') break;
    offset = dataEnd + 4;
  }

  return { texts, hasTime, hasExif };
}

function classifyTextKeyword(keyword: string): {
  group: MetadataField['group'];
  sensitivity: MetadataField['sensitivity'];
  explanation: string;
  privacyRelevance: string;
} {
  const lower = keyword.toLowerCase();
  if (/(author|creator|artist|owner|email|user|comment|copyright|description)/.test(lower)) {
    return {
      group: 'Personal Information',
      sensitivity: /(author|creator|artist|owner|email|user)/.test(lower) ? 'medium' : 'low',
      explanation: `Embedded text field ("${keyword}") stored inside the PNG metadata chunk.`,
      privacyRelevance: 'May reveal personal names, notes, or ownership details.',
    };
  }
  if (/(software|tool|source|time|date|title|generator|prompt|parameters)/.test(lower)) {
    return {
      group: 'Document Information',
      sensitivity: 'low',
      explanation: `Embedded image property ("${keyword}") recording editing or creation context.`,
      privacyRelevance: 'Shows what tool or workflow produced the image.',
    };
  }
  return {
    group: 'Technical Information',
    sensitivity: 'low',
    explanation: `Custom PNG metadata chunk ("${keyword}").`,
    privacyRelevance: 'Low impact unless it contains custom identifying notes.',
  };
}

export async function analyzeImage(
  buffer: Buffer,
  fileType: SupportedFileType
): Promise<{ fields: MetadataField[]; warnings: string[] }> {
  const fields: MetadataField[] = [];
  const warnings: string[] = [];

  const isSelectiveSupported = fileType === 'JPG' || fileType === 'JPEG' || fileType === 'PNG';
  const tiffNote =
    fileType === 'TIFF'
      ? 'TIFF files support full metadata stripping only; individual tag selection is not available for TIFF.'
      : undefined;

  let sharpMeta: SharpMetadata | null = null;
  try {
    sharpMeta = await sharp(buffer, { limitInputPixels: 100_000_000 }).metadata();
  } catch {
    warnings.push('Could not read low-level image container headers via Sharp.');
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = (await exifr.parse(buffer, {
      tiff: true,
      exif: true,
      gps: true,
      iptc: true,
      xmp: true,
      icc: true,
      mergeOutput: false,
      sanitize: true,
      reviveValues: true,
    } as Parameters<typeof exifr.parse>[1])) as Record<string, unknown> | null;
  } catch {
    warnings.push('No readable EXIF/XMP/IPTC block was found or the block could not be parsed.');
  }

  const ifd0 = (parsed?.ifd0 ?? {}) as Record<string, unknown>;
  const exif = (parsed?.exif ?? {}) as Record<string, unknown>;
  const gps = (parsed?.gps ?? {}) as Record<string, unknown>;
  const xmp = (parsed?.xmp ?? {}) as Record<string, unknown>;
  const iptc = (parsed?.iptc ?? {}) as Record<string, unknown>;
  const icc = (parsed?.icc ?? {}) as Record<string, unknown>;

  const pushField = (field: MetadataField) => {
    if (!field.value || !field.value.trim()) return;
    if (tiffNote && field.removable && !field.removalNote) {
      field.removalNote = tiffNote;
    }
    fields.push(field);
  };

  // --- GPS (High Sensitivity) ---
  if (typeof gps.latitude === 'number' && Number.isFinite(gps.latitude)) {
    pushField({
      id: 'gps.latitude',
      key: 'GPSLatitude',
      label: 'GPS Latitude',
      value: formatGpsCoordinate(gps.latitude, 'N', 'S'),
      group: 'Personal Information',
      explanation: 'Latitude coordinate recorded when the image was captured.',
      privacyRelevance: 'High — can pinpoint a home, workplace, school, or exact visit location.',
      sensitivity: 'high',
      source: 'GPS IFD',
      removable: true,
    });
  }

  if (typeof gps.longitude === 'number' && Number.isFinite(gps.longitude)) {
    pushField({
      id: 'gps.longitude',
      key: 'GPSLongitude',
      label: 'GPS Longitude',
      value: formatGpsCoordinate(gps.longitude, 'E', 'W'),
      group: 'Personal Information',
      explanation: 'Longitude coordinate recorded when the image was captured.',
      privacyRelevance: 'High — combined with latitude, pinpoints the exact physical location.',
      sensitivity: 'high',
      source: 'GPS IFD',
      removable: true,
    });
  }

  if (typeof gps.GPSAltitude === 'number' && Number.isFinite(gps.GPSAltitude)) {
    const ref = gps.GPSAltitudeRef === 1 ? 'below sea level' : 'above sea level';
    pushField({
      id: 'gps.altitude',
      key: 'GPSAltitude',
      label: 'GPS Altitude',
      value: `${gps.GPSAltitude.toFixed(1)} m (${ref})`,
      group: 'Personal Information',
      explanation: 'Elevation above or below sea level recorded by the device GPS.',
      privacyRelevance: 'Medium — may narrow down floor level, terrain, or flight altitude.',
      sensitivity: 'medium',
      source: 'GPS IFD',
      removable: true,
    });
  }

  // --- Personal / Device / Ownership ---
  const artist = cleanValueString(ifd0.Artist ?? xmp.creator ?? iptc.Byline);
  if (artist) {
    pushField({
      id: 'exif.artist',
      key: 'Artist',
      label: 'Author / Artist',
      value: artist,
      group: 'Personal Information',
      explanation: 'Name of the photographer, creator, or device owner stored in the image.',
      privacyRelevance: 'Medium — directly reveals who created or owns the file.',
      sensitivity: 'medium',
      source: 'EXIF / XMP / IPTC',
      removable: true,
    });
  }

  const copyright = cleanValueString(ifd0.Copyright ?? xmp.rights ?? iptc.CopyrightNotice);
  if (copyright) {
    pushField({
      id: 'exif.copyright',
      key: 'Copyright',
      label: 'Copyright Notice',
      value: copyright,
      group: 'Personal Information',
      explanation: 'Copyright holder information embedded in the image metadata.',
      privacyRelevance: 'Medium — may contain personal names, emails, or company details.',
      sensitivity: 'medium',
      source: 'EXIF / XMP / IPTC',
      removable: true,
    });
  }

  const ownerName = cleanValueString(exif.CameraOwnerName ?? exif.OwnerName);
  if (ownerName) {
    pushField({
      id: 'exif.ownerName',
      key: 'CameraOwnerName',
      label: 'Camera Owner Name',
      value: ownerName,
      group: 'Personal Information',
      explanation: 'Owner name configured inside the camera firmware.',
      privacyRelevance: 'High — directly links the image to a specific individual.',
      sensitivity: 'high',
      source: 'EXIF',
      removable: true,
    });
  }

  const serialNumber = cleanValueString(exif.BodySerialNumber ?? exif.LensSerialNumber);
  if (serialNumber) {
    pushField({
      id: 'exif.serialNumber',
      key: 'BodySerialNumber',
      label: 'Device / Lens Serial Number',
      value: serialNumber,
      group: 'Personal Information',
      explanation: 'Unique hardware serial number recorded by the camera body or lens.',
      privacyRelevance: 'High — can link multiple anonymous photos back to the same physical device.',
      sensitivity: 'high',
      source: 'EXIF',
      removable: true,
    });
  }

  const make = cleanValueString(ifd0.Make);
  if (make) {
    pushField({
      id: 'exif.make',
      key: 'Make',
      label: 'Camera Manufacturer',
      value: make,
      group: 'Personal Information',
      explanation: 'Manufacturer of the phone, camera, or scanner that captured the image.',
      privacyRelevance: 'Medium — contributes to device fingerprinting.',
      sensitivity: 'medium',
      source: 'EXIF IFD0',
      removable: true,
    });
  }

  const model = cleanValueString(ifd0.Model);
  if (model) {
    pushField({
      id: 'exif.model',
      key: 'Model',
      label: 'Camera / Device Model',
      value: model,
      group: 'Personal Information',
      explanation: 'Specific phone or camera model used to take the photo.',
      privacyRelevance: 'Medium — reveals the device you own and helps fingerprint files.',
      sensitivity: 'medium',
      source: 'EXIF IFD0',
      removable: true,
    });
  }

  const lensModel = cleanValueString(exif.LensModel);
  if (lensModel) {
    pushField({
      id: 'exif.lensModel',
      key: 'LensModel',
      label: 'Lens Model',
      value: lensModel,
      group: 'Personal Information',
      explanation: 'Optical lens identifier attached to the camera when captured.',
      privacyRelevance: 'Low — narrows down camera hardware configuration.',
      sensitivity: 'low',
      source: 'EXIF',
      removable: true,
    });
  }

  const userComment = cleanValueString(exif.UserComment ?? ifd0.ImageDescription ?? xmp.description);
  if (userComment) {
    pushField({
      id: 'exif.userComment',
      key: 'UserComment',
      label: 'Description / Comment',
      value: userComment,
      group: 'Personal Information',
      explanation: 'Caption, note, or embedded comment saved inside the image.',
      privacyRelevance: 'Medium — comments can accidentally contain names, notes, or private context.',
      sensitivity: 'medium',
      source: 'EXIF / XMP',
      removable: true,
    });
  }

  const locationCity = cleanValueString(iptc.City ?? xmp.City);
  const locationCountry = cleanValueString(iptc.Country ?? xmp.Country);
  if (locationCity || locationCountry) {
    pushField({
      id: 'iptc.location',
      key: 'Location',
      label: 'Tagged Location',
      value: [locationCity, locationCountry].filter(Boolean).join(', '),
      group: 'Personal Information',
      explanation: 'City or country tag stored inside IPTC or XMP metadata.',
      privacyRelevance: 'High — exposes geographic context even if GPS coordinates are removed.',
      sensitivity: 'high',
      source: 'IPTC / XMP',
      removable: true,
    });
  }

  // --- Document / Capture Information ---
  const capturedDate = formatDateValue(exif.DateTimeOriginal ?? exif.CreateDate ?? xmp.CreateDate);
  if (capturedDate) {
    pushField({
      id: 'exif.dateTimeOriginal',
      key: 'DateTimeOriginal',
      label: 'Date & Time Captured',
      value: capturedDate,
      group: 'Document Information',
      explanation: 'Original date and time when the photo or scan was captured.',
      privacyRelevance: 'Medium — reveals your timeline, schedule, or when an event occurred.',
      sensitivity: 'medium',
      source: 'EXIF',
      removable: true,
    });
  }

  const modifiedDate = formatDateValue(ifd0.ModifyDate ?? xmp.ModifyDate);
  if (modifiedDate) {
    pushField({
      id: 'exif.modifyDate',
      key: 'ModifyDate',
      label: 'Last Modified Date',
      value: modifiedDate,
      group: 'Document Information',
      explanation: 'Timestamp of the most recent edit saved to the image.',
      privacyRelevance: 'Low — reveals when the file was edited or exported.',
      sensitivity: 'low',
      source: 'EXIF / XMP',
      removable: true,
    });
  }

  const software = cleanValueString(ifd0.Software ?? xmp.CreatorTool);
  if (software) {
    pushField({
      id: 'exif.software',
      key: 'Software',
      label: 'Software Used',
      value: software,
      group: 'Document Information',
      explanation: 'Application, OS, or firmware version that saved or edited the image.',
      privacyRelevance: 'Low — reveals editing tools or operating system versions.',
      sensitivity: 'low',
      source: 'EXIF / XMP',
      removable: true,
    });
  }

  const xmpTitle = cleanValueString(xmp.title ?? iptc.ObjectName);
  if (xmpTitle) {
    pushField({
      id: 'xmp.title',
      key: 'Title',
      label: 'Image Title',
      value: xmpTitle,
      group: 'Document Information',
      explanation: 'Title stored in XMP or IPTC metadata.',
      privacyRelevance: 'Low — may reflect original subject or internal naming.',
      sensitivity: 'low',
      source: 'XMP / IPTC',
      removable: true,
    });
  }

  // --- Technical Information ---
  if (sharpMeta?.width && sharpMeta?.height) {
    pushField({
      id: 'tech.dimensions',
      key: 'Dimensions',
      label: 'Image Dimensions',
      value: `${sharpMeta.width} × ${sharpMeta.height} px`,
      group: 'Technical Information',
      explanation: 'Pixel width and height of the image canvas.',
      privacyRelevance: 'Low — general image geometry required for display.',
      sensitivity: 'low',
      source: 'Image Header',
      removable: false,
      removalNote: 'Structural property required to render the image.',
    });
  }

  if (sharpMeta?.format) {
    pushField({
      id: 'tech.format',
      key: 'Format',
      label: 'File Format',
      value: sharpMeta.format.toUpperCase(),
      group: 'Technical Information',
      explanation: 'Detected container encoding format.',
      privacyRelevance: 'Low — standard format metadata.',
      sensitivity: 'low',
      source: 'Image Header',
      removable: false,
      removalNote: 'Structural property of the file.',
    });
  }

  if (sharpMeta?.space) {
    pushField({
      id: 'tech.colorSpace',
      key: 'ColorSpace',
      label: 'Color Space',
      value: sharpMeta.space.toUpperCase(),
      group: 'Technical Information',
      explanation: 'Color model used to encode pixel values.',
      privacyRelevance: 'Low — technical display property.',
      sensitivity: 'low',
      source: 'Image Header',
      removable: false,
      removalNote: 'Structural color representation.',
    });
  }

  if (sharpMeta?.density) {
    pushField({
      id: 'tech.density',
      key: 'Density',
      label: 'Resolution (DPI)',
      value: `${sharpMeta.density} DPI`,
      group: 'Technical Information',
      explanation: 'Print pixel density stored in the image header.',
      privacyRelevance: 'Low — technical printing information.',
      sensitivity: 'low',
      source: 'Image Header',
      removable: false,
      removalNote: 'Header resolution value.',
    });
  }

  const orientationRaw = ifd0.Orientation ?? sharpMeta?.orientation;
  if (orientationRaw !== undefined && orientationRaw !== null) {
    const orientationLabelMap: Record<number, string> = {
      1: '1 (Normal / Upright)',
      2: '2 (Mirrored horizontal)',
      3: '3 (Rotated 180°)',
      4: '4 (Mirrored vertical)',
      5: '5 (Mirrored horizontal & rotated 270°)',
      6: '6 (Rotated 90° CW)',
      7: '7 (Mirrored horizontal & rotated 90°)',
      8: '8 (Rotated 270° CW)',
    };
    const num = Number(orientationRaw);
    pushField({
      id: 'exif.orientation',
      key: 'Orientation',
      label: 'Orientation',
      value: orientationLabelMap[num] ?? cleanValueString(orientationRaw) ?? '',
      group: 'Technical Information',
      explanation: 'Rotation flag indicating how the camera was held when capturing the image.',
      privacyRelevance: 'Low — removed after physically rotating pixels during cleaning.',
      sensitivity: 'low',
      source: 'EXIF IFD0',
      removable: true,
    });
  }

  const iccDesc = cleanValueString(icc.ProfileDescription);
  if (iccDesc) {
    pushField({
      id: 'icc.description',
      key: 'ICCProfile',
      label: 'Color Profile (ICC)',
      value: iccDesc,
      group: 'Technical Information',
      explanation: 'Embedded color calibration profile, which may reference a monitor or editor.',
      privacyRelevance: 'Low — occasionally reveals display hardware or color software.',
      sensitivity: 'low',
      source: 'ICC Profile',
      removable: !isSelectiveSupported ? true : false,
      removalNote: 'Stripped automatically when performing full metadata removal.',
    });
  }

  if (exif.ExposureTime || exif.FNumber || exif.ISO || exif.FocalLength) {
    const parts: string[] = [];
    if (typeof exif.FocalLength === 'number') parts.push(`${exif.FocalLength}mm`);
    if (typeof exif.FNumber === 'number') parts.push(`f/${exif.FNumber}`);
    if (typeof exif.ExposureTime === 'number') {
      parts.push(
        exif.ExposureTime < 1
          ? `1/${Math.round(1 / exif.ExposureTime)}s`
          : `${exif.ExposureTime}s`
      );
    }
    if (typeof exif.ISO === 'number') parts.push(`ISO ${exif.ISO}`);
    if (parts.length > 0) {
      pushField({
        id: 'exif.cameraSettings',
        key: 'CameraSettings',
        label: 'Exposure Settings',
        value: parts.join(' · '),
        group: 'Technical Information',
        explanation: 'Aperture, shutter speed, focal length, and ISO recorded at capture.',
        privacyRelevance: 'Low — technical photo parameters.',
        sensitivity: 'low',
        source: 'EXIF',
        removable: true,
      });
    }
  }

  // --- Extra EXIF fields actually present ---
  const handledKeys = new Set([
    'Make',
    'Model',
    'Artist',
    'Copyright',
    'Software',
    'Orientation',
    'ModifyDate',
    'ImageDescription',
    'DateTimeOriginal',
    'CreateDate',
    'CameraOwnerName',
    'OwnerName',
    'BodySerialNumber',
    'LensSerialNumber',
    'LensModel',
    'UserComment',
    'ExposureTime',
    'FNumber',
    'ISO',
    'FocalLength',
    'GPSLatitude',
    'GPSLongitude',
    'GPSLatitudeRef',
    'GPSLongitudeRef',
    'GPSAltitude',
    'GPSAltitudeRef',
    'latitude',
    'longitude',
    'ExifOffset',
    'GPSInfo',
    'InteropOffset',
    'ColorSpace',
    'ExifImageWidth',
    'ExifImageHeight',
    'PixelXDimension',
    'PixelYDimension',
    'XResolution',
    'YResolution',
    'ResolutionUnit',
  ]);

  let extraCount = 0;
  for (const [sectionName, sectionObj] of [
    ['EXIF IFD0', ifd0],
    ['EXIF', exif],
    ['XMP', xmp],
    ['IPTC', iptc],
  ] as const) {
    if (!sectionObj || typeof sectionObj !== 'object') continue;
    for (const [key, rawVal] of Object.entries(sectionObj)) {
      if (handledKeys.has(key) || extraCount >= 18) continue;
      if (/(Offset|Pointer|Version|ComponentsConfiguration|MakerNote)/i.test(key)) continue;
      const val =
        key.toLowerCase().includes('date') || key.toLowerCase().includes('time')
          ? formatDateValue(rawVal)
          : cleanValueString(rawVal);
      if (!val || val.length > 160) continue;

      extraCount += 1;
      pushField({
        id: `${sectionName.toLowerCase().replace(/\s+/g, '_')}.${key}`,
        key,
        label: key.replace(/([a-z])([A-Z])/g, '$1 $2'),
        value: val,
        group: sectionName === 'IPTC' ? 'Document Information' : 'Technical Information',
        explanation: `Additional field detected in the ${sectionName} metadata block.`,
        privacyRelevance: 'Low — standard embedded attribute; review before sharing publicly.',
        sensitivity: 'low',
        source: sectionName,
        removable: true,
      });
    }
  }

  // --- PNG specific chunks (lossless detection) ---
  if (fileType === 'PNG') {
    const pngInfo = parsePngTextChunks(buffer);
    if (pngInfo.hasTime) {
      pushField({
        id: 'png.time',
        key: 'tIME',
        label: 'Last Modified Time (PNG)',
        value: pngInfo.hasTime,
        group: 'Document Information',
        explanation: 'Last modification timestamp embedded in the PNG tIME chunk.',
        privacyRelevance: 'Low — reveals when the PNG was last written.',
        sensitivity: 'low',
        source: 'PNG tIME Chunk',
        removable: true,
      });
    }
    if (pngInfo.hasExif && !parsed) {
      pushField({
        id: 'png.exif',
        key: 'eXIf',
        label: 'Embedded EXIF Chunk',
        value: 'Present',
        group: 'Document Information',
        explanation: 'This PNG contains a raw eXIf metadata chunk.',
        privacyRelevance: 'Medium — may store camera, software, or location details.',
        sensitivity: 'medium',
        source: 'PNG eXIf Chunk',
        removable: true,
      });
    }
    for (const entry of pngInfo.texts) {
      const meta = classifyTextKeyword(entry.keyword);
      pushField({
        id: `png.text.${entry.keyword}`,
        key: entry.keyword,
        label: entry.keyword,
        value: entry.value,
        group: meta.group,
        explanation: meta.explanation,
        privacyRelevance: meta.privacyRelevance,
        sensitivity: meta.sensitivity,
        source: `PNG ${entry.chunkType} Chunk`,
        removable: true,
      });
    }
  }

  // Detect XMP block presence in raw JPEG buffer if exifr missed raw packets
  if ((fileType === 'JPG' || fileType === 'JPEG') && buffer.includes(Buffer.from('http://ns.adobe.com/xap/1.0/'))) {
    const hasAnyXmp = fields.some((f) => f.source.includes('XMP'));
    if (!hasAnyXmp) {
      pushField({
        id: 'xmp.rawPacket',
        key: 'XMPPacket',
        label: 'Embedded XMP Packet',
        value: 'Present in APP1 segment',
        group: 'Document Information',
        explanation: 'An Adobe XMP metadata packet is embedded in this JPEG file.',
        privacyRelevance: 'Low — may include editing history or application markers.',
        sensitivity: 'low',
        source: 'JPEG APP1 XMP',
        removable: true,
      });
    }
  }

  return {
    fields: dedupeFields(fields),
    warnings,
  };
}
