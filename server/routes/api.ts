import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ScanRecord } from '@prisma/client';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import type {
  CleaningSummary,
  MetadataField,
  RiskLevel,
  ScanRecordDTO,
  ScanSummaryItem,
  SupportedFileType,
} from '../../src/types.ts';
import { analyzeFileBuffer } from '../analysis/analyzer.ts';
import { cleanFileMetadata } from '../cleaning/cleaner.ts';
import { MAX_UPLOAD_CEILING_MB, UPLOAD_TMP_DIR } from '../config.ts';
import { getOrCreateSettings, prisma } from '../db.ts';
import { generatePrivacyReportPdf } from '../report/pdfReport.ts';
import {
  ensureWithinDirectory,
  sanitizeFileName,
  validateUploadedFile,
} from '../security/fileValidation.ts';
import {
  clearAllTempFiles,
  deleteTempFile,
  deleteTempFilesForScan,
  getActiveTempCount,
  readTempFile,
  storeTempFile,
} from '../security/tempStore.ts';

export const apiRouter = Router();

const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

const processingLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Upload rate limit reached. Please wait a moment before scanning again.' },
});

apiRouter.use(generalLimiter);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(UPLOAD_TMP_DIR, { recursive: true, mode: 0o700 })
      .then(() => cb(null, UPLOAD_TMP_DIR))
      .catch((err) => cb(err, UPLOAD_TMP_DIR));
  },
  filename: (_req, _file, cb) => {
    cb(null, `${crypto.randomUUID()}.upload`);
  },
});

const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: MAX_UPLOAD_CEILING_MB * 1024 * 1024,
    files: 1,
    fields: 10,
  },
});

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toScanDTO(
  row: ScanRecord,
  extras?: { tempToken?: string | null; tempExpiresAt?: string | null }
): ScanRecordDTO {
  return {
    id: row.id,
    fileName: row.fileName,
    fileType: row.fileType as SupportedFileType,
    mimeType: row.mimeType,
    fileSize: row.fileSize,
    sha256: row.sha256,
    scanStatus: row.scanStatus,
    metadataCount: row.metadataCount,
    riskLevel: row.riskLevel as RiskLevel,
    riskSummary: row.riskSummary,
    riskReasons: parseJsonSafe<string[]>(row.riskReasonsJson, []),
    metadata: parseJsonSafe<MetadataField[]>(row.metadataJson, []),
    warnings: parseJsonSafe<string[]>(row.warningsJson, []),
    cleaningHistory: parseJsonSafe<CleaningSummary | null>(row.cleaningHistoryJson, null),
    createdAt: row.createdAt.toISOString(),
    persisted: true,
    tempToken: extras?.tempToken ?? null,
    tempExpiresAt: extras?.tempExpiresAt ?? null,
  };
}

function toSummaryItem(row: ScanRecord): ScanSummaryItem {
  return {
    id: row.id,
    fileName: row.fileName,
    fileType: row.fileType as SupportedFileType,
    fileSize: row.fileSize,
    metadataCount: row.metadataCount,
    riskLevel: row.riskLevel as RiskLevel,
    hasCleaning: Boolean(row.cleaningHistoryJson),
    createdAt: row.createdAt.toISOString(),
  };
}

async function unlinkUploadSafely(file?: Express.Multer.File): Promise<void> {
  if (!file?.path) return;
  try {
    const safePath = ensureWithinDirectory(UPLOAD_TMP_DIR, path.resolve(file.path));
    await fs.unlink(safePath);
  } catch {
    // Already cleaned
  }
}

function handleMulterUpload(req: Request, res: Response, next: NextFunction): void {
  uploadMiddleware.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: `File exceeds the maximum server limit of ${MAX_UPLOAD_CEILING_MB} MB.`,
        });
        return;
      }
      res.status(400).json({ error: 'Invalid upload request. Please select a single file.' });
      return;
    }
    res.status(400).json({ error: 'Could not process the uploaded file.' });
  });
}

// --- Health ---
apiRouter.get('/health', (_req, res) => {
  res.json({
    ok: true,
    activeTempFiles: getActiveTempCount(),
  });
});

// --- Settings ---
apiRouter.get('/settings', async (_req, res) => {
  try {
    const settings = await getOrCreateSettings();
    res.json(settings);
  } catch {
    res.status(500).json({ error: 'Failed to load settings.' });
  }
});

const settingsPatchSchema = z.object({
  saveHistory: z.boolean().optional(),
  maxFileSizeMb: z.number().int().min(1).max(MAX_UPLOAD_CEILING_MB).optional(),
  autoCleanTempFiles: z.boolean().optional(),
});

apiRouter.patch('/settings', async (req, res) => {
  const parsed = settingsPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings values provided.' });
    return;
  }

  try {
    const existing = await getOrCreateSettings();
    const updated = await prisma.appSettings.update({
      where: { id: 'default' },
      data: {
        saveHistory: parsed.data.saveHistory ?? existing.saveHistory,
        maxFileSizeMb: parsed.data.maxFileSizeMb ?? existing.maxFileSizeMb,
        autoCleanTempFiles: parsed.data.autoCleanTempFiles ?? existing.autoCleanTempFiles,
      },
    });
    res.json({
      saveHistory: updated.saveHistory,
      maxFileSizeMb: updated.maxFileSizeMb,
      autoCleanTempFiles: updated.autoCleanTempFiles,
      tempFileTtlMinutes: existing.tempFileTtlMinutes,
      serverMaxCeilingMb: existing.serverMaxCeilingMb,
      updatedAt: updated.updatedAt.toISOString(),
    });
  } catch {
    res.status(500).json({ error: 'Failed to save settings.' });
  }
});

// --- Scans ---
apiRouter.post('/scans', processingLimiter, handleMulterUpload, async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'Please select a file to scan.' });
    return;
  }

  try {
    const settings = await getOrCreateSettings();
    const maxBytes = settings.maxFileSizeMb * 1024 * 1024;
    if (uploaded.size > maxBytes) {
      res.status(413).json({
        error: `File size exceeds your configured limit of ${settings.maxFileSizeMb} MB. You can adjust this in Settings.`,
      });
      return;
    }

    const safeUploadPath = ensureWithinDirectory(UPLOAD_TMP_DIR, path.resolve(uploaded.path));
    const buffer = await fs.readFile(safeUploadPath);

    let validated;
    try {
      validated = await validateUploadedFile(buffer, uploaded.originalname);
    } catch (validationErr) {
      res.status(400).json({
        error:
          validationErr instanceof Error
            ? validationErr.message
            : 'Invalid or unsupported file format.',
      });
      return;
    }

    const analysis = await analyzeFileBuffer(buffer, validated.fileType);

    if (settings.saveHistory) {
      const record = await prisma.scanRecord.create({
        data: {
          fileName: validated.safeFileName,
          fileType: validated.fileType,
          mimeType: validated.mimeType,
          fileSize: buffer.length,
          sha256: analysis.sha256,
          scanStatus: 'completed',
          metadataCount: analysis.fields.length,
          riskLevel: analysis.riskLevel,
          riskSummary: analysis.riskSummary,
          riskReasonsJson: JSON.stringify(analysis.riskReasons),
          metadataJson: JSON.stringify(analysis.fields),
          warningsJson: JSON.stringify(analysis.warnings),
        },
      });

      const temp = await storeTempFile({
        buffer,
        fileName: validated.safeFileName,
        mimeType: validated.mimeType,
        fileType: validated.fileType,
        scanId: record.id,
        kind: 'session',
      });

      res.status(201).json(toScanDTO(record, { tempToken: temp.token, tempExpiresAt: temp.expiresAt }));
      return;
    }

    // History disabled: do not persist scan record in SQLite
    const temp = await storeTempFile({
      buffer,
      fileName: validated.safeFileName,
      mimeType: validated.mimeType,
      fileType: validated.fileType,
      scanId: null,
      kind: 'session',
    });

    const ephemeralDTO: ScanRecordDTO = {
      id: `ephemeral-${crypto.randomUUID()}`,
      fileName: validated.safeFileName,
      fileType: validated.fileType,
      mimeType: validated.mimeType,
      fileSize: buffer.length,
      sha256: analysis.sha256,
      scanStatus: 'completed',
      metadataCount: analysis.fields.length,
      riskLevel: analysis.riskLevel,
      riskSummary: analysis.riskSummary,
      riskReasons: analysis.riskReasons,
      metadata: analysis.fields,
      warnings: analysis.warnings,
      cleaningHistory: null,
      createdAt: new Date().toISOString(),
      persisted: false,
      tempToken: temp.token,
      tempExpiresAt: temp.expiresAt,
    };

    res.status(201).json(ephemeralDTO);
  } catch (err) {
    console.error('[DataShadow] Scan failed:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Unable to analyze this file. Ensure it is not corrupted and try again.' });
  } finally {
    // Always delete the raw multer upload file immediately after analysis
    await unlinkUploadSafely(uploaded);
  }
});

apiRouter.get('/scans', async (req, res) => {
  try {
    const limitParam = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.floor(limitParam), 1), 200) : 50;
    const riskParam = typeof req.query.risk === 'string' ? req.query.risk : '';
    const queryParam = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const where: { riskLevel?: string; fileName?: { contains: string } } = {};
    if (riskParam === 'Low' || riskParam === 'Medium' || riskParam === 'High') {
      where.riskLevel = riskParam;
    }
    if (queryParam) {
      where.fileName = { contains: queryParam.slice(0, 120) };
    }

    const [rows, total] = await Promise.all([
      prisma.scanRecord.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      prisma.scanRecord.count({ where }),
    ]);

    res.json({
      items: rows.map(toSummaryItem),
      total,
    });
  } catch {
    res.status(500).json({ error: 'Failed to load scan history.' });
  }
});

apiRouter.get('/scans/:id', async (req, res) => {
  const id = req.params.id;
  if (!id || id.length > 100) {
    res.status(400).json({ error: 'Invalid scan identifier.' });
    return;
  }

  try {
    const record = await prisma.scanRecord.findUnique({ where: { id } });
    if (!record) {
      res.status(404).json({ error: 'Scan report not found.' });
      return;
    }
    res.json(toScanDTO(record));
  } catch {
    res.status(500).json({ error: 'Failed to load scan report.' });
  }
});

apiRouter.delete('/scans', async (_req, res) => {
  try {
    const result = await prisma.scanRecord.deleteMany({});
    await clearAllTempFiles();
    res.json({ deletedCount: result.count });
  } catch {
    res.status(500).json({ error: 'Failed to clear scan history.' });
  }
});

apiRouter.delete('/scans/:id', async (req, res) => {
  const id = req.params.id;
  if (!id || id.length > 100) {
    res.status(400).json({ error: 'Invalid scan identifier.' });
    return;
  }

  try {
    const existing = await prisma.scanRecord.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Scan record not found.' });
      return;
    }
    await prisma.scanRecord.delete({ where: { id } });
    await deleteTempFilesForScan(id);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to delete scan record.' });
  }
});

// --- Temp file management ---
apiRouter.delete('/temp/:token', async (req, res) => {
  const removed = await deleteTempFile(req.params.token);
  res.json({ ok: true, removed });
});

apiRouter.delete('/temp', async (_req, res) => {
  const removedCount = await clearAllTempFiles();
  res.json({ ok: true, removedCount });
});

// --- Metadata cleaning ---
const cleanBodySchema = z.object({
  mode: z.enum(['all', 'selected']).default('all'),
  selectedFields: z.array(z.string().max(200)).max(200).default([]),
  tempToken: z.string().max(100).optional(),
  // Optional client-provided file metadata for non-persisted ephemeral scans
  expectedSha256: z.string().max(100).optional(),
});

apiRouter.post('/clean', processingLimiter, handleMulterUpload, async (req, res) => {
  const uploaded = req.file;
  try {
    const settings = await getOrCreateSettings();

    let rawSelected: string[] = [];
    if (typeof req.body?.selectedFields === 'string') {
      try {
        const parsed = JSON.parse(req.body.selectedFields);
        if (Array.isArray(parsed)) rawSelected = parsed.map(String);
      } catch {
        rawSelected = [];
      }
    } else if (Array.isArray(req.body?.selectedFields)) {
      rawSelected = req.body.selectedFields.map(String);
    }

    const parsedBody = cleanBodySchema.safeParse({
      mode: req.body?.mode ?? 'all',
      selectedFields: rawSelected,
      tempToken: req.body?.tempToken || undefined,
      expectedSha256: req.body?.expectedSha256 || undefined,
    });

    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid cleaning options provided.' });
      return;
    }

    const { mode, selectedFields, tempToken } = parsedBody.data;
    const scanId = typeof req.body?.scanId === 'string' ? req.body.scanId : null;

    if (mode === 'selected' && selectedFields.length === 0) {
      res.status(400).json({ error: 'Select at least one metadata field to remove, or choose Remove All.' });
      return;
    }

    let sourceBuffer: Buffer | null = null;
    let sourceFileName = '';
    let sourceFileType: SupportedFileType | null = null;
    let sourceMimeType = '';

    if (uploaded) {
      const safePath = ensureWithinDirectory(UPLOAD_TMP_DIR, path.resolve(uploaded.path));
      const maxBytes = settings.maxFileSizeMb * 1024 * 1024;
      if (uploaded.size > maxBytes) {
        res.status(413).json({
          error: `File exceeds your configured limit of ${settings.maxFileSizeMb} MB.`,
        });
        return;
      }
      sourceBuffer = await fs.readFile(safePath);
      const validated = await validateUploadedFile(sourceBuffer, uploaded.originalname);
      sourceFileName = validated.safeFileName;
      sourceFileType = validated.fileType;
      sourceMimeType = validated.mimeType;
    } else if (tempToken) {
      const tempObj = await readTempFile(tempToken, 'session');
      if (!tempObj) {
        res.status(404).json({
          error:
            'The temporary working copy has expired or been discarded. Please upload the file again to create a cleaned copy.',
        });
        return;
      }
      sourceBuffer = tempObj.buffer;
      sourceFileName = tempObj.entry.fileName;
      sourceFileType = tempObj.entry.fileType as SupportedFileType;
      sourceMimeType = tempObj.entry.mimeType;
    } else {
      res.status(400).json({ error: 'No source file available for cleaning. Please upload the file again.' });
      return;
    }

    // Re-analyze the exact source buffer to ensure the diff is grounded in real current data
    const originalAnalysis = await analyzeFileBuffer(sourceBuffer, sourceFileType);

    const { cleanedBuffer, summary } = await cleanFileMetadata({
      buffer: sourceBuffer,
      fileName: sourceFileName,
      fileType: sourceFileType,
      mode,
      selectedFields,
      originalFields: originalAnalysis.fields,
      originalRiskLevel: originalAnalysis.riskLevel,
    });

    // Save cleaned artifact to short-lived download token
    const download = await storeTempFile({
      buffer: cleanedBuffer,
      fileName: summary.cleanedFileName,
      mimeType: sourceMimeType,
      fileType: sourceFileType,
      scanId: scanId && !scanId.startsWith('ephemeral-') ? scanId : null,
      kind: 'download',
      oneTimeDownload: settings.autoCleanTempFiles,
    });

    let updatedScan: ScanRecordDTO | undefined;
    if (scanId && !scanId.startsWith('ephemeral-')) {
      const existing = await prisma.scanRecord.findUnique({ where: { id: scanId } });
      if (existing) {
        const updated = await prisma.scanRecord.update({
          where: { id: scanId },
          data: {
            cleaningHistoryJson: JSON.stringify(summary),
          },
        });
        updatedScan = toScanDTO(updated, { tempToken: tempToken ?? null });
      }
    }

    res.json({
      cleaning: summary,
      downloadToken: download.token,
      downloadExpiresAt: download.expiresAt,
      updatedScan,
    });
  } catch (err) {
    console.error('[DataShadow] Clean failed:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'Could not clean metadata from this file. The original file was not modified.',
    });
  } finally {
    await unlinkUploadSafely(uploaded);
  }
});

// --- Cleaned file download ---
apiRouter.get('/downloads/:token', async (req, res) => {
  const token = req.params.token;
  const item = await readTempFile(token, 'download');
  if (!item) {
    res.status(404).json({ error: 'Download link has expired or was already used.' });
    return;
  }

  const safeName = sanitizeFileName(item.entry.fileName);
  const encodedName = encodeURIComponent(safeName);

  res.setHeader('Content-Type', item.entry.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Content-Length', String(item.buffer.length));
  res.send(item.buffer);

  if (item.entry.oneTimeDownload) {
    await deleteTempFile(token);
  }
});

// --- PDF Report Generation (persisted scan) ---
apiRouter.get('/scans/:id/report', async (req, res) => {
  const id = req.params.id;
  if (!id || id.length > 100) {
    res.status(400).json({ error: 'Invalid scan identifier.' });
    return;
  }

  try {
    const record = await prisma.scanRecord.findUnique({ where: { id } });
    if (!record) {
      res.status(404).json({ error: 'Scan report not found.' });
      return;
    }

    const dto = toScanDTO(record);
    const pdfBuffer = await generatePrivacyReportPdf(dto);
    const stem = sanitizeFileName(dto.fileName).replace(/\.[^.]+$/, '');
    const reportName = sanitizeFileName(`DataShadow-Report-${stem}.pdf`);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${reportName.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuffer);
  } catch (err) {
    console.error('[DataShadow] Report generation failed:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Could not generate PDF report.' });
  }
});

// --- PDF Report Generation (ephemeral scan when history disabled) ---
const ephemeralReportSchema = z.object({
  id: z.string(),
  fileName: z.string().max(250),
  fileType: z.enum(['JPG', 'JPEG', 'PNG', 'TIFF', 'PDF', 'DOCX', 'PPTX', 'XLSX']),
  mimeType: z.string().max(160),
  fileSize: z.number().int().min(0),
  sha256: z.string().max(128),
  scanStatus: z.string().max(40),
  metadataCount: z.number().int().min(0),
  riskLevel: z.enum(['Low', 'Medium', 'High']),
  riskSummary: z.string().max(600),
  riskReasons: z.array(z.string().max(400)).max(50),
  metadata: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      label: z.string(),
      value: z.string(),
      group: z.enum(['Personal Information', 'Document Information', 'Technical Information']),
      explanation: z.string(),
      privacyRelevance: z.string(),
      sensitivity: z.enum(['low', 'medium', 'high']),
      source: z.string(),
      removable: z.boolean(),
      removalNote: z.string().optional(),
    })
  ).max(300),
  warnings: z.array(z.string().max(500)).max(50).default([]),
  cleaningHistory: z.any().nullable().optional(),
  createdAt: z.string(),
  persisted: z.boolean().default(false),
});

apiRouter.post('/reports/pdf', async (req, res) => {
  const parsed = ephemeralReportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid report payload.' });
    return;
  }

  try {
    const dto = parsed.data as ScanRecordDTO;
    const pdfBuffer = await generatePrivacyReportPdf(dto);
    const stem = sanitizeFileName(dto.fileName).replace(/\.[^.]+$/, '');
    const reportName = sanitizeFileName(`DataShadow-Report-${stem}.pdf`);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${reportName.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuffer);
  } catch {
    res.status(500).json({ error: 'Could not generate PDF report.' });
  }
});
