import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DOWNLOAD_TMP_DIR,
  SESSION_TMP_DIR,
  TEMP_FILE_TTL_MS,
  UPLOAD_TMP_DIR,
} from '../config.ts';
import { ensureWithinDirectory, sanitizeFileName } from './fileValidation.ts';

interface TempEntry {
  token: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  fileType: string;
  scanId: string | null;
  expiresAt: number;
  kind: 'session' | 'download';
  oneTimeDownload: boolean;
}

const tempRegistry = new Map<string, TempEntry>();
let sweepInterval: NodeJS.Timeout | null = null;

function isValidToken(token: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    token
  );
}

export async function initTempDirectories(): Promise<void> {
  await Promise.all([
    fs.mkdir(UPLOAD_TMP_DIR, { recursive: true, mode: 0o700 }),
    fs.mkdir(SESSION_TMP_DIR, { recursive: true, mode: 0o700 }),
    fs.mkdir(DOWNLOAD_TMP_DIR, { recursive: true, mode: 0o700 }),
  ]);

  // Remove any stale files left over from a previous server run
  await clearAllTempFiles();

  if (!sweepInterval) {
    sweepInterval = setInterval(() => {
      void sweepExpiredTempFiles();
    }, 60_000);
    sweepInterval.unref();
  }
}

export async function storeTempFile(params: {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  fileType: string;
  scanId?: string | null;
  kind: 'session' | 'download';
  ttlMs?: number;
  oneTimeDownload?: boolean;
}): Promise<{ token: string; expiresAt: string }> {
  const token = crypto.randomUUID();
  const baseDir = params.kind === 'session' ? SESSION_TMP_DIR : DOWNLOAD_TMP_DIR;
  await fs.mkdir(baseDir, { recursive: true, mode: 0o700 });

  const filePath = ensureWithinDirectory(baseDir, path.join(baseDir, `${token}.bin`));
  await fs.writeFile(filePath, params.buffer, { mode: 0o600 });

  const expiresAt = Date.now() + (params.ttlMs ?? TEMP_FILE_TTL_MS);
  tempRegistry.set(token, {
    token,
    filePath,
    fileName: sanitizeFileName(params.fileName),
    mimeType: params.mimeType,
    fileType: params.fileType,
    scanId: params.scanId ?? null,
    expiresAt,
    kind: params.kind,
    oneTimeDownload: Boolean(params.oneTimeDownload),
  });

  return {
    token,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export async function readTempFile(
  token: string,
  expectedKind: 'session' | 'download'
): Promise<{ entry: TempEntry; buffer: Buffer } | null> {
  if (!isValidToken(token)) return null;
  const entry = tempRegistry.get(token);
  if (!entry || entry.kind !== expectedKind) return null;

  if (Date.now() > entry.expiresAt) {
    await deleteTempFile(token);
    return null;
  }

  const baseDir = expectedKind === 'session' ? SESSION_TMP_DIR : DOWNLOAD_TMP_DIR;
  const safePath = ensureWithinDirectory(baseDir, entry.filePath);

  try {
    const buffer = await fs.readFile(safePath);
    return { entry, buffer };
  } catch {
    tempRegistry.delete(token);
    return null;
  }
}

export async function deleteTempFile(token: string): Promise<boolean> {
  if (!isValidToken(token)) return false;
  const entry = tempRegistry.get(token);
  if (!entry) return false;
  tempRegistry.delete(token);

  const baseDir = entry.kind === 'session' ? SESSION_TMP_DIR : DOWNLOAD_TMP_DIR;
  try {
    const safePath = ensureWithinDirectory(baseDir, entry.filePath);
    await fs.unlink(safePath);
  } catch {
    // Already removed
  }
  return true;
}

export async function deleteTempFilesForScan(scanId: string): Promise<number> {
  const tokensToDelete: string[] = [];
  for (const [token, entry] of tempRegistry.entries()) {
    if (entry.scanId === scanId) {
      tokensToDelete.push(token);
    }
  }
  for (const token of tokensToDelete) {
    await deleteTempFile(token);
  }
  return tokensToDelete.length;
}

export async function sweepExpiredTempFiles(): Promise<number> {
  const now = Date.now();
  let removed = 0;

  for (const [token, entry] of tempRegistry.entries()) {
    if (now > entry.expiresAt) {
      await deleteTempFile(token);
      removed += 1;
    }
  }

  // Also purge any untracked files older than TTL in upload/session/download dirs
  for (const dir of [UPLOAD_TMP_DIR, SESSION_TMP_DIR, DOWNLOAD_TMP_DIR]) {
    try {
      const files = await fs.readdir(dir);
      for (const file of files) {
        const candidate = ensureWithinDirectory(dir, path.join(dir, file));
        const stat = await fs.stat(candidate);
        if (stat.isFile() && now - stat.mtimeMs > TEMP_FILE_TTL_MS) {
          await fs.unlink(candidate).catch(() => {});
          removed += 1;
        }
      }
    } catch {
      // Directory may not exist yet
    }
  }

  return removed;
}

export async function clearAllTempFiles(): Promise<number> {
  let removed = 0;
  tempRegistry.clear();

  for (const dir of [UPLOAD_TMP_DIR, SESSION_TMP_DIR, DOWNLOAD_TMP_DIR]) {
    try {
      const files = await fs.readdir(dir);
      for (const file of files) {
        const candidate = ensureWithinDirectory(dir, path.join(dir, file));
        await fs.unlink(candidate).catch(() => {});
        removed += 1;
      }
    } catch {
      // Ignore missing dir
    }
  }

  return removed;
}

export function getActiveTempCount(): number {
  const now = Date.now();
  let count = 0;
  for (const entry of tempRegistry.values()) {
    if (now <= entry.expiresAt) count += 1;
  }
  return count;
}
