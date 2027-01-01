import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  Check,
  Download,
  Loader2,
  Eraser,
  Upload,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { cleanMetadataRequest } from '../lib/api.ts';
import { formatBytes } from '../lib/format.ts';
import type { CleaningSummary, ScanRecordDTO } from '../types.ts';
import { RiskLabel } from './RiskLabel.tsx';

interface CleanMetadataPanelProps {
  scan: ScanRecordDTO;
  isOpen: boolean;
  onClose: () => void;
  onCleaned: (summary: CleaningSummary, updatedScan?: ScanRecordDTO) => void;
}

export function CleanMetadataPanel({
  scan,
  isOpen,
  onClose,
  onCleaned,
}: CleanMetadataPanelProps) {
  const removableFields = scan.metadata.filter((f) => f.removable);
  const [mode, setMode] = useState<'all' | 'selected'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(removableFields.map((f) => f.id))
  );
  const [reuploadFile, setReuploadFile] = useState<File | null>(null);
  const [isCleaning, setIsCleaning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    summary: CleaningSummary;
    downloadToken: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const hasTempCopy = Boolean(scan.tempToken);
  const isTiff = scan.fileType === 'TIFF';

  const toggleField = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleClean = async () => {
    setError(null);
    if (!hasTempCopy && !reuploadFile) {
      setError('Please select the original file to create a cleaned copy.');
      return;
    }
    if (mode === 'selected' && selectedIds.size === 0) {
      setError('Select at least one metadata field to remove, or choose Remove All.');
      return;
    }

    setIsCleaning(true);
    try {
      const res = await cleanMetadataRequest({
        scanId: scan.id,
        mode: isTiff ? 'all' : mode,
        selectedFields: isTiff ? removableFields.map((f) => f.id) : Array.from(selectedIds),
        tempToken: reuploadFile ? null : scan.tempToken,
        file: reuploadFile,
      });

      setResult({
        summary: res.cleaning,
        downloadToken: res.downloadToken,
      });
      onCleaned(res.cleaning, res.updatedScan);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not clean metadata from this file.'
      );
    } finally {
      setIsCleaning(false);
    }
  };

  const handleDownloadCleaned = () => {
    if (!result) return;
    const link = document.createElement('a');
    link.href = `/api/downloads/${encodeURIComponent(result.downloadToken)}`;
    link.download = result.summary.cleanedFileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.99 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-2xl max-h-[88vh] flex flex-col bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="clean-dialog-title"
          >
            {/* Header */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h2 id="clean-dialog-title" className="text-lg font-semibold text-slate-900">
                  Clean metadata
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 truncate max-w-md">
                  Creates a new cleaned copy. Your original file is never overwritten.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close clean dialog"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="px-6 py-5 overflow-y-auto space-y-5 flex-1">
              {error && (
                <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {!result ? (
                <>
                  {!hasTempCopy && (
                    <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                      <p className="text-sm text-slate-700">
                        DataShadow does not retain original files after your session ends. Re-select{' '}
                        <span className="font-medium text-slate-900">{scan.fileName}</span> to generate a cleaned copy.
                      </p>
                      <div className="flex items-center gap-3">
                        <input
                          ref={fileInputRef}
                          type="file"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0] ?? null;
                            setReuploadFile(f);
                            setError(null);
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap"
                        >
                          <Upload className="h-3.5 w-3.5" />
                          {reuploadFile ? 'Change file' : 'Select original file'}
                        </button>
                        {reuploadFile && (
                          <span className="text-xs text-slate-600 truncate">
                            {reuploadFile.name} ({formatBytes(reuploadFile.size)})
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {isTiff && (
                    <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                      TIFF supports full metadata stripping only. All removable metadata will be stripped while preserving the image pixels.
                    </div>
                  )}

                  {!isTiff && (
                    <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                      <button
                        type="button"
                        onClick={() => setMode('all')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          mode === 'all'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Remove all supported ({removableFields.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setMode('selected')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          mode === 'selected'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Choose fields
                      </button>
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <h3 className="text-xs font-medium text-slate-500">
                        Preview of detected metadata
                      </h3>
                      {mode === 'selected' && !isTiff && removableFields.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedIds.size === removableFields.length) {
                              setSelectedIds(new Set());
                            } else {
                              setSelectedIds(new Set(removableFields.map((f) => f.id)));
                            }
                          }}
                          className="text-xs text-indigo-700 hover:underline whitespace-nowrap"
                        >
                          {selectedIds.size === removableFields.length ? 'Clear all' : 'Select all'}
                        </button>
                      )}
                    </div>

                    <div className="border-t border-slate-200 divide-y divide-slate-100 max-h-72 overflow-y-auto">
                      {scan.metadata.length === 0 ? (
                        <p className="py-6 text-sm text-slate-500 text-center">
                          No metadata fields were found in this file.
                        </p>
                      ) : (
                        scan.metadata.map((field) => {
                          const checked = mode === 'all' || isTiff || selectedIds.has(field.id);
                          const disabled = !field.removable || mode === 'all' || isTiff;
                          return (
                            <label
                              key={field.id}
                              className={`flex items-start gap-3 py-3 text-sm ${
                                field.removable ? 'cursor-pointer' : 'opacity-60'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={field.removable && checked}
                                disabled={disabled}
                                onChange={() => toggleField(field.id)}
                                className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-700 focus:ring-indigo-600"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-baseline justify-between gap-2">
                                  <span className="font-medium text-slate-900">{field.label}</span>
                                  <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
                                    {field.removable ? 'Removable' : 'Structural'}
                                  </span>
                                </div>
                                <p className="text-xs font-mono text-slate-600 truncate mt-0.5 tabular-nums">
                                  {field.value}
                                </p>
                                {!field.removable && field.removalNote && (
                                  <p className="text-xs text-slate-500 mt-0.5">{field.removalNote}</p>
                                )}
                              </div>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-5">
                  <div className="flex items-start gap-3 p-4 rounded-lg bg-emerald-50 border border-emerald-200">
                    <Check className="h-5 w-5 text-emerald-700 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-emerald-950">
                        Cleaned copy verified by re-scan
                      </p>
                      <p className="text-xs text-emerald-800">
                        Removed <span className="font-semibold tabular-nums">{result.summary.removedCount}</span> field
                        {result.summary.removedCount === 1 ? '' : 's'} ·{' '}
                        <span className="font-semibold tabular-nums">{result.summary.remainingCount}</span> remaining ·{' '}
                        {formatBytes(result.summary.originalFileSize)} → {formatBytes(result.summary.cleanedFileSize)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-sm text-slate-700">
                    <span>Risk change:</span>
                    <RiskLabel level={result.summary.originalRiskLevel} />
                    <span aria-hidden="true" className="text-slate-400">→</span>
                    <RiskLabel level={result.summary.cleanedRiskLevel} />
                  </div>

                  {result.summary.warnings.length > 0 && (
                    <div className="space-y-1.5 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3.5">
                      {result.summary.warnings.map((w, idx) => (
                        <p key={idx}>{w}</p>
                      ))}
                    </div>
                  )}

                  <div>
                    <h3 className="text-xs font-medium text-slate-500 mb-2">
                      Before & after comparison
                    </h3>
                    <div className="border-t border-slate-200 divide-y divide-slate-100 max-h-64 overflow-y-auto">
                      {result.summary.entries.map((entry) => (
                        <div key={entry.fieldId} className="py-2.5 flex items-start justify-between gap-4 text-xs">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900">{entry.label}</p>
                            <p className="font-mono text-slate-500 truncate mt-0.5 line-through decoration-slate-300">
                              {entry.status === 'removed' ? entry.originalValue : ''}
                            </p>
                            {entry.status !== 'removed' && (
                              <p className="font-mono text-slate-600 truncate mt-0.5">
                                {entry.cleanedValue ?? entry.originalValue}
                              </p>
                            )}
                            {entry.note && (
                              <p className="text-slate-500 mt-0.5">{entry.note}</p>
                            )}
                          </div>
                          <span
                            className={`whitespace-nowrap shrink-0 font-medium ${
                              entry.status === 'removed'
                                ? 'text-emerald-700'
                                : entry.status === 'modified'
                                  ? 'text-indigo-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {entry.status === 'removed'
                              ? 'Removed'
                              : entry.status === 'modified'
                                ? 'Updated'
                                : 'Retained'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
              {!result ? (
                <>
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={isCleaning}
                    className="px-4 py-2 text-sm font-medium text-slate-700 hover:text-slate-900 transition-colors whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleClean}
                    disabled={isCleaning || removableFields.length === 0}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-indigo-700 text-white hover:bg-indigo-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                  >
                    {isCleaning ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Cleaning & verifying…
                      </>
                    ) : (
                      <>
                        <Eraser className="h-4 w-4" />
                        Create cleaned copy
                      </>
                    )}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-sm font-medium text-slate-700 hover:text-slate-900 transition-colors whitespace-nowrap"
                  >
                    Done
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCleaned}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-indigo-700 text-white hover:bg-indigo-800 transition-colors whitespace-nowrap"
                  >
                    <Download className="h-4 w-4" />
                    Download cleaned file
                  </button>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
