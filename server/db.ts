import { PrismaClient } from '@prisma/client';
import type { AppSettingsDTO } from '../src/types.ts';
import { MAX_UPLOAD_CEILING_MB, TEMP_FILE_TTL_MINUTES } from './config.ts';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export async function getOrCreateSettings(): Promise<AppSettingsDTO> {
  const row = await prisma.appSettings.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      saveHistory: true,
      maxFileSizeMb: Math.min(25, MAX_UPLOAD_CEILING_MB),
      autoCleanTempFiles: true,
    },
  });

  return {
    saveHistory: row.saveHistory,
    maxFileSizeMb: Math.min(row.maxFileSizeMb, MAX_UPLOAD_CEILING_MB),
    autoCleanTempFiles: row.autoCleanTempFiles,
    tempFileTtlMinutes: TEMP_FILE_TTL_MINUTES,
    serverMaxCeilingMb: MAX_UPLOAD_CEILING_MB,
    updatedAt: row.updatedAt.toISOString(),
  };
}
