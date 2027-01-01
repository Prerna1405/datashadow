import type {
  AppSettingsDTO,
  CleanResponseDTO,
  ScanRecordDTO,
  ScanSummaryItem,
} from '../types.ts';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function parseError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data?.error) return data.error;
  } catch {
    // Non-JSON response
  }
  return `Request failed (${res.status}).`;
}

export async function fetchSettings(): Promise<AppSettingsDTO> {
  const res = await fetch('/api/settings');
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
  return (await res.json()) as AppSettingsDTO;
}

export async function updateSettings(
  patch: Partial<Pick<AppSettingsDTO, 'saveHistory' | 'maxFileSizeMb' | 'autoCleanTempFiles'>>
): Promise<AppSettingsDTO> {
  const res = await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
  return (await res.json()) as AppSettingsDTO;
}

export async function fetchScans(params?: {
  limit?: number;
  risk?: string;
  q?: string;
}): Promise<{ items: ScanSummaryItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.risk && params.risk !== 'All') qs.set('risk', params.risk);
  if (params?.q?.trim()) qs.set('q', params.q.trim());

  const res = await fetch(`/api/scans?${qs.toString()}`);
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
  return (await res.json()) as { items: ScanSummaryItem[]; total: number };
}

export async function fetchScanById(id: string): Promise<ScanRecordDTO> {
  const res = await fetch(`/api/scans/${encodeURIComponent(id)}`);
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
  return (await res.json()) as ScanRecordDTO;
}

export async function deleteScanById(id: string): Promise<void> {
  const res = await fetch(`/api/scans/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
}

export async function clearAllScans(): Promise<{ deletedCount: number }> {
  const res = await fetch('/api/scans', { method: 'DELETE' });
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
  return (await res.json()) as { deletedCount: number };
}

export async function discardTempFile(token: string): Promise<void> {
  await fetch(`/api/temp/${encodeURIComponent(token)}`, { method: 'DELETE' });
}

export async function clearAllTempFilesApi(): Promise<{ removedCount: number }> {
  const res = await fetch('/api/temp', { method: 'DELETE' });
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
  return (await res.json()) as { removedCount: number };
}

export interface UploadScanOptions {
  file: File;
  onProgress: (percent: number, phase: 'uploading' | 'scanning') => void;
  onRegisterAbort: (abortFn: () => void) => void;
}

export function uploadFileForScan(options: UploadScanOptions): Promise<ScanRecordDTO> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/scans');
    xhr.responseType = 'json';

    options.onRegisterAbort(() => {
      xhr.abort();
    });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        options.onProgress(pct, pct >= 99 ? 'scanning' : 'uploading');
      }
    };

    xhr.upload.onload = () => {
      options.onProgress(100, 'scanning');
    };

    xhr.onload = () => {
      const payload = xhr.response;
      if (xhr.status >= 200 && xhr.status < 300 && payload) {
        resolve(payload as ScanRecordDTO);
      } else {
        const message =
          payload && typeof payload === 'object' && 'error' in payload
            ? String((payload as { error: unknown }).error)
            : `Scan failed (${xhr.status}).`;
        reject(new ApiError(message, xhr.status));
      }
    };

    xhr.onerror = () => {
      reject(new ApiError('Network error while uploading the file.', 0));
    };

    xhr.onabort = () => {
      reject(new ApiError('Upload cancelled.', -1));
    };

    const form = new FormData();
    form.append('file', options.file);
    xhr.send(form);
  });
}

export async function cleanMetadataRequest(params: {
  scanId: string;
  mode: 'all' | 'selected';
  selectedFields: string[];
  tempToken?: string | null;
  file?: File | null;
}): Promise<CleanResponseDTO> {
  const form = new FormData();
  form.append('scanId', params.scanId);
  form.append('mode', params.mode);
  form.append('selectedFields', JSON.stringify(params.selectedFields));
  if (params.file) {
    form.append('file', params.file);
  } else if (params.tempToken) {
    form.append('tempToken', params.tempToken);
  }

  const res = await fetch('/api/clean', {
    method: 'POST',
    body: form,
  });
  if (!res.ok) throw new ApiError(await parseError(res), res.status);
  return (await res.json()) as CleanResponseDTO;
}

export async function downloadPdfReport(scan: ScanRecordDTO): Promise<void> {
  const isPersisted = scan.persisted && !scan.id.startsWith('ephemeral-');
  const res = isPersisted
    ? await fetch(`/api/scans/${encodeURIComponent(scan.id)}/report`)
    : await fetch('/api/reports/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scan),
      });

  if (!res.ok) {
    throw new ApiError(await parseError(res), res.status);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stem = scan.fileName.replace(/\.[^.]+$/, '');
  a.href = url;
  a.download = `DataShadow-Report-${stem}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
