import crypto from 'node:crypto';
import type { MetadataField, RiskLevel, SupportedFileType } from '../../src/types.ts';
import { analyzeImage } from './imageAnalyzer.ts';
import { assessPrivacyRisk } from './metadataCatalog.ts';
import { analyzeOfficeDocument } from './officeAnalyzer.ts';
import { analyzePdf } from './pdfAnalyzer.ts';

export interface AnalysisOutput {
  sha256: string;
  fields: MetadataField[];
  warnings: string[];
  riskLevel: RiskLevel;
  riskSummary: string;
  riskReasons: string[];
}

export async function analyzeFileBuffer(
  buffer: Buffer,
  fileType: SupportedFileType
): Promise<AnalysisOutput> {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  let result: { fields: MetadataField[]; warnings: string[] };

  if (fileType === 'JPG' || fileType === 'JPEG' || fileType === 'PNG' || fileType === 'TIFF') {
    result = await analyzeImage(buffer, fileType);
  } else if (fileType === 'PDF') {
    result = await analyzePdf(buffer);
  } else {
    result = await analyzeOfficeDocument(buffer, fileType);
  }

  const risk = assessPrivacyRisk(result.fields);

  return {
    sha256,
    fields: result.fields,
    warnings: result.warnings,
    riskLevel: risk.riskLevel,
    riskSummary: risk.riskSummary,
    riskReasons: risk.riskReasons,
  };
}
