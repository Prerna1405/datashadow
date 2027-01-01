import type { MetadataField, RiskLevel } from '../../src/types.ts';

export function formatDateValue(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  }
  const str = String(val).trim();
  if (!str) return null;

  // Handle EXIF date format "YYYY:MM:DD HH:MM:SS"
  const exifMatch = /^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/.exec(str);
  if (exifMatch) {
    return `${exifMatch[1]}-${exifMatch[2]}-${exifMatch[3]} ${exifMatch[4]}:${exifMatch[5]}:${exifMatch[6]}`;
  }

  // Handle PDF date format "D:YYYYMMDDHHmmSSOHH'mm'"
  const pdfMatch = /^D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/.exec(str);
  if (pdfMatch) {
    const hh = pdfMatch[4] ?? '00';
    const mm = pdfMatch[5] ?? '00';
    const ss = pdfMatch[6] ?? '00';
    return `${pdfMatch[1]}-${pdfMatch[2]}-${pdfMatch[3]} ${hh}:${mm}:${ss}`;
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime()) && /\d{4}/.test(str)) {
    return parsed.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  }

  return str;
}

export function cleanValueString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) return null;
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : null;
  }
  if (Array.isArray(val)) {
    const items = val
      .map((item) => cleanValueString(item))
      .filter((item): item is string => Boolean(item));
    return items.length > 0 ? items.join(', ') : null;
  }
  if (typeof val === 'object') {
    const maybeLang = val as { value?: unknown };
    if (typeof maybeLang.value === 'string') {
      return maybeLang.value.replace(/\u0000/g, '').trim() || null;
    }
    return null;
  }
  const str = String(val).replace(/\u0000/g, '').trim();
  if (!str) return null;
  return str.length > 500 ? `${str.slice(0, 497)}...` : str;
}

export function formatGpsCoordinate(decimal: number, posLabel: string, negLabel: string): string {
  const dir = decimal >= 0 ? posLabel : negLabel;
  const abs = Math.abs(decimal);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  return `${decimal.toFixed(6)}° (${deg}° ${min}' ${sec.toFixed(2)}" ${dir})`;
}

export function dedupeFields(fields: MetadataField[]): MetadataField[] {
  const seen = new Set<string>();
  const result: MetadataField[] = [];
  for (const field of fields) {
    if (!field.value || !field.value.trim()) continue;
    const key = field.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(field);
  }
  return result;
}

export interface RiskAssessment {
  riskLevel: RiskLevel;
  riskSummary: string;
  riskReasons: string[];
}

export function assessPrivacyRisk(fields: MetadataField[]): RiskAssessment {
  const highFields = fields.filter((f) => f.sensitivity === 'high');
  const mediumFields = fields.filter((f) => f.sensitivity === 'medium');

  const reasons: string[] = [];

  const hasGps = fields.some((f) => f.id.startsWith('gps.'));
  if (hasGps) {
    reasons.push('Exact GPS location coordinates were detected in this file.');
  }

  const serialOrOwner = highFields.filter((f) => !f.id.startsWith('gps.'));
  if (serialOrOwner.length > 0) {
    const names = serialOrOwner.slice(0, 3).map((f) => f.label).join(', ');
    reasons.push(`High-sensitivity identifying fields were found: ${names}.`);
  }

  if (highFields.length > 0) {
    return {
      riskLevel: 'High',
      riskSummary: hasGps
        ? 'This file exposes precise location data that could reveal where it was captured or stored.'
        : 'This file contains highly identifying metadata that may directly link back to a person, account, or specific device.',
      riskReasons: reasons,
    };
  }

  if (mediumFields.length > 0) {
    const personalMedium = mediumFields.filter((f) => f.group === 'Personal Information');
    if (personalMedium.length > 0) {
      const labels = personalMedium.slice(0, 3).map((f) => f.label).join(', ');
      reasons.push(`Identifiable creator or device metadata found: ${labels}.`);
    }
    const otherMedium = mediumFields.filter((f) => f.group !== 'Personal Information');
    if (otherMedium.length > 0) {
      const labels = otherMedium.slice(0, 3).map((f) => f.label).join(', ');
      reasons.push(`Activity or workflow context found: ${labels}.`);
    }

    return {
      riskLevel: 'Medium',
      riskSummary:
        'This file reveals identifiable details such as an author name, device model, organization, or editing timeline.',
      riskReasons: reasons,
    };
  }

  return {
    riskLevel: 'Low',
    riskSummary:
      fields.length === 0
        ? 'No embedded metadata fields were discovered in this file.'
        : 'This file only exposes general technical or formatting properties with limited personal identifying value.',
    riskReasons:
      fields.length === 0
        ? ['No author, location, device, or property records were found in supported metadata sections.']
        : ['No GPS coordinates, author names, or unique device identifiers were detected.'],
  };
}
