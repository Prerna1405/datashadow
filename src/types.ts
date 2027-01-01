export type SupportedFileType =
  | 'JPG'
  | 'JPEG'
  | 'PNG'
  | 'TIFF'
  | 'PDF'
  | 'DOCX'
  | 'PPTX'
  | 'XLSX';

export type MetadataGroup =
  | 'Personal Information'
  | 'Document Information'
  | 'Technical Information';

export type PrivacySensitivity = 'low' | 'medium' | 'high';

export type RiskLevel = 'Low' | 'Medium' | 'High';

export interface MetadataField {
  id: string;
  key: string;
  label: string;
  value: string;
  group: MetadataGroup;
  explanation: string;
  privacyRelevance: string;
  sensitivity: PrivacySensitivity;
  source: string;
  removable: boolean;
  removalNote?: string;
}

export interface CleaningDiffEntry {
  fieldId: string;
  label: string;
  group: MetadataGroup;
  originalValue: string;
  cleanedValue: string | null;
  status: 'removed' | 'modified' | 'retained';
  note?: string;
}

export interface CleaningSummary {
  cleanedAt: string;
  mode: 'all' | 'selected';
  requestedFields: string[];
  originalFileSize: number;
  cleanedFileSize: number;
  originalFieldCount: number;
  cleanedFieldCount: number;
  removedCount: number;
  remainingCount: number;
  originalRiskLevel: RiskLevel;
  cleanedRiskLevel: RiskLevel;
  warnings: string[];
  entries: CleaningDiffEntry[];
  remainingFields: MetadataField[];
  cleanedFileName: string;
}

export interface ScanRecordDTO {
  id: string;
  fileName: string;
  fileType: SupportedFileType;
  mimeType: string;
  fileSize: number;
  sha256: string;
  scanStatus: string;
  metadataCount: number;
  riskLevel: RiskLevel;
  riskSummary: string;
  riskReasons: string[];
  metadata: MetadataField[];
  warnings: string[];
  cleaningHistory: CleaningSummary | null;
  createdAt: string;
  persisted: boolean;
  tempToken?: string | null;
  tempExpiresAt?: string | null;
}

export interface ScanSummaryItem {
  id: string;
  fileName: string;
  fileType: SupportedFileType;
  fileSize: number;
  metadataCount: number;
  riskLevel: RiskLevel;
  hasCleaning: boolean;
  createdAt: string;
}

export interface AppSettingsDTO {
  saveHistory: boolean;
  maxFileSizeMb: number;
  autoCleanTempFiles: boolean;
  tempFileTtlMinutes: number;
  serverMaxCeilingMb: number;
  updatedAt: string;
}

export interface CleanResponseDTO {
  cleaning: CleaningSummary;
  downloadToken: string;
  downloadExpiresAt: string;
  updatedScan?: ScanRecordDTO;
}

export const SUPPORTED_EXTENSIONS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.tiff',
  '.tif',
  '.pdf',
  '.docx',
  '.pptx',
  '.xlsx',
] as const;

export const SUPPORTED_TYPE_LABELS: SupportedFileType[] = [
  'JPG',
  'JPEG',
  'PNG',
  'TIFF',
  'PDF',
  'DOCX',
  'PPTX',
  'XLSX',
];

export const RISK_DISCLAIMER =
  'This risk level is a heuristic based on the sensitivity of detected metadata fields. It is not a guarantee of privacy or security, and metadata alone does not mean a file is unsafe.';
