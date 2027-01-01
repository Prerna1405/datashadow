import path from 'node:path';

export const APP_ROOT = process.cwd();
export const TEMP_ROOT = path.resolve(APP_ROOT, '.tmp', 'datashadow');
export const UPLOAD_TMP_DIR = path.resolve(TEMP_ROOT, 'uploads');
export const SESSION_TMP_DIR = path.resolve(TEMP_ROOT, 'sessions');
export const DOWNLOAD_TMP_DIR = path.resolve(TEMP_ROOT, 'downloads');

const parsedCeiling = Number(process.env.MAX_UPLOAD_CEILING_MB ?? 50);
export const MAX_UPLOAD_CEILING_MB =
  Number.isFinite(parsedCeiling) && parsedCeiling >= 5 && parsedCeiling <= 100
    ? Math.floor(parsedCeiling)
    : 50;

const parsedTtl = Number(process.env.TEMP_FILE_TTL_MINUTES ?? 10);
export const TEMP_FILE_TTL_MINUTES =
  Number.isFinite(parsedTtl) && parsedTtl >= 1 && parsedTtl <= 60
    ? Math.floor(parsedTtl)
    : 10;

export const TEMP_FILE_TTL_MS = TEMP_FILE_TTL_MINUTES * 60 * 1000;

export const ZIP_MAX_ENTRIES = 1000;
export const ZIP_MAX_SINGLE_ENTRY_BYTES = 25 * 1024 * 1024;
export const ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES = 80 * 1024 * 1024;
