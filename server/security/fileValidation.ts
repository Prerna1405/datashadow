import path from 'node:path';
import JSZip from 'jszip';
import type { SupportedFileType } from '../../src/types.ts';
import {
  ZIP_MAX_ENTRIES,
  ZIP_MAX_SINGLE_ENTRY_BYTES,
  ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES,
} from '../config.ts';

export interface ValidatedFile {
  fileType: SupportedFileType;
  mimeType: string;
  extension: string;
  safeFileName: string;
}

const EXTENSION_TO_ALLOWED_TYPES: Record<string, SupportedFileType[]> = {
  '.jpg': ['JPG', 'JPEG'],
  '.jpeg': ['JPEG', 'JPG'],
  '.png': ['PNG'],
  '.tif': ['TIFF'],
  '.tiff': ['TIFF'],
  '.pdf': ['PDF'],
  '.docx': ['DOCX'],
  '.pptx': ['PPTX'],
  '.xlsx': ['XLSX'],
};

const TYPE_TO_MIME: Record<SupportedFileType, string> = {
  JPG: 'image/jpeg',
  JPEG: 'image/jpeg',
  PNG: 'image/png',
  TIFF: 'image/tiff',
  PDF: 'application/pdf',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  PPTX: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const BLOCKED_EXECUTABLE_SIGNATURES: Array<{ name: string; check: (b: Buffer) => boolean }> = [
  {
    name: 'Windows executable (PE/MZ)',
    check: (b) => b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a,
  },
  {
    name: 'ELF executable',
    check: (b) =>
      b.length >= 4 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46,
  },
  {
    name: 'Mach-O executable',
    check: (b) =>
      b.length >= 4 &&
      ((b[0] === 0xfe && b[1] === 0xed && b[2] === 0xfa && (b[3] === 0xce || b[3] === 0xcf)) ||
        (b[0] === 0xcf && b[1] === 0xfa && b[2] === 0xed && b[3] === 0xfe) ||
        (b[0] === 0xca && b[1] === 0xfe && b[2] === 0xba && b[3] === 0xbe)),
  },
  {
    name: 'Shell script',
    check: (b) => b.length >= 2 && b[0] === 0x23 && b[1] === 0x21,
  },
];

export function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName || 'file');
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'uploaded_file';
  }

  if (cleaned.length > 180) {
    const ext = path.extname(cleaned).slice(0, 12);
    const stem = cleaned.slice(0, 180 - ext.length);
    return `${stem}${ext}`;
  }

  return cleaned;
}

export function buildCleanedFileName(originalFileName: string, fileType: SupportedFileType): string {
  const safe = sanitizeFileName(originalFileName);
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  const fallbackExt = `.${fileType.toLowerCase()}`;
  const finalExt = ext && EXTENSION_TO_ALLOWED_TYPES[ext.toLowerCase()] ? ext : fallbackExt;
  return sanitizeFileName(`${stem}.cleaned${finalExt}`);
}

export function ensureWithinDirectory(baseDir: string, candidatePath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(candidatePath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return resolvedTarget;
}

function isJpeg(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function isPng(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function isTiff(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  const le = buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00;
  const be = buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a;
  return le || be;
}

function isPdf(buf: Buffer): boolean {
  if (buf.length < 5) return false;
  // Allow up to 1024 leading bytes per PDF spec tolerance
  const head = buf.subarray(0, Math.min(buf.length, 1024));
  return head.includes(Buffer.from('%PDF-', 'ascii'));
}

function isZip(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
    (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
  );
}

export async function safeLoadZip(buffer: Buffer): Promise<JSZip> {
  const zip = await JSZip.loadAsync(buffer);
  const entryNames = Object.keys(zip.files);

  if (entryNames.length > ZIP_MAX_ENTRIES) {
    throw new Error('Archive exceeds maximum allowed entry count.');
  }

  let totalUncompressed = 0;
  for (const name of entryNames) {
    if (name.includes('..') || path.isAbsolute(name)) {
      throw new Error('Archive contains unsafe file paths.');
    }
    const entry = zip.files[name];
    if (entry.dir) continue;
    const data = (entry as unknown as { _data?: { uncompressedSize?: number } })._data;
    const size = data?.uncompressedSize;
    if (typeof size === 'number' && size > 0) {
      if (size > ZIP_MAX_SINGLE_ENTRY_BYTES) {
        throw new Error('Archive contains an entry that exceeds the safe size limit.');
      }
      totalUncompressed += size;
      if (totalUncompressed > ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('Archive expanded size exceeds the safe processing limit.');
      }
    }
  }

  return zip;
}

export async function readZipEntryTextSafe(
  zip: JSZip,
  entryName: string,
  maxBytes = 4 * 1024 * 1024
): Promise<string | null> {
  const entry = zip.file(entryName);
  if (!entry) return null;
  const buf = await entry.async('nodebuffer');
  if (buf.length > maxBytes) {
    return null;
  }
  return buf.toString('utf8');
}

export async function validateUploadedFile(
  buffer: Buffer,
  originalName: string
): Promise<ValidatedFile> {
  if (!buffer || buffer.length === 0) {
    throw new Error('The uploaded file is empty.');
  }

  const safeFileName = sanitizeFileName(originalName);
  const ext = path.extname(safeFileName).toLowerCase();

  if (!ext || !EXTENSION_TO_ALLOWED_TYPES[ext]) {
    throw new Error(
      'Unsupported file extension. Allowed formats: JPG, JPEG, PNG, TIFF, PDF, DOCX, PPTX, XLSX.'
    );
  }

  for (const sig of BLOCKED_EXECUTABLE_SIGNATURES) {
    if (sig.check(buffer)) {
      throw new Error('Executable or script files are not allowed.');
    }
  }

  let detectedType: SupportedFileType | null = null;

  if (isJpeg(buffer)) {
    detectedType = ext === '.jpg' ? 'JPG' : 'JPEG';
  } else if (isPng(buffer)) {
    detectedType = 'PNG';
  } else if (isTiff(buffer)) {
    detectedType = 'TIFF';
  } else if (isPdf(buffer)) {
    detectedType = 'PDF';
  } else if (isZip(buffer)) {
    let zip: JSZip;
    try {
      zip = await safeLoadZip(buffer);
    } catch (err) {
      throw new Error(
        err instanceof Error
          ? err.message
          : 'Could not safely inspect the Office document archive.'
      );
    }

    const hasContentTypes = Boolean(zip.file('[Content_Types].xml'));
    if (!hasContentTypes) {
      throw new Error('The uploaded archive is not a valid Office Open XML document.');
    }

    if (zip.file('word/document.xml')) {
      detectedType = 'DOCX';
    } else if (zip.file('ppt/presentation.xml')) {
      detectedType = 'PPTX';
    } else if (zip.file('xl/workbook.xml')) {
      detectedType = 'XLSX';
    } else {
      throw new Error('The uploaded Office file structure is unsupported or corrupted.');
    }
  }

  if (!detectedType) {
    throw new Error(
      'File content does not match any supported format (JPG, JPEG, PNG, TIFF, PDF, DOCX, PPTX, XLSX).'
    );
  }

  const allowedForExt = EXTENSION_TO_ALLOWED_TYPES[ext];
  if (!allowedForExt.includes(detectedType)) {
    throw new Error(
      `File extension (${ext}) does not match actual file content (${detectedType}). Please upload a valid file.`
    );
  }

  return {
    fileType: detectedType,
    mimeType: TYPE_TO_MIME[detectedType],
    extension: ext,
    safeFileName,
  };
}
