import { motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowRight,
  FileText,
  Loader2,
  UploadCloud,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { RiskLabel } from '../components/RiskLabel.tsx';
import {
  ApiError,
  fetchScans,
  fetchSettings,
  uploadFileForScan,
} from '../lib/api.ts';
import {
  formatBytes,
  formatRelativeDate,
  validateClientFile,
} from '../lib/format.ts';
import {
  SUPPORTED_EXTENSIONS,
  SUPPORTED_TYPE_LABELS,
  type ScanSummaryItem,
} from '../types.ts';

export function DashboardPage() {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortUploadRef = useRef<(() => void) | null>(null);

  const [maxFileSizeMb, setMaxFileSizeMb] = useState(25);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scanPhase, setScanPhase] = useState<'idle' | 'uploading' | 'scanning'>('idle');
  const [progress, setProgress] = useState(0);

  const [recentScans, setRecentScans] = useState<ScanSummaryItem[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(true);

  const loadDashboardData = useCallback(async () => {
    try {
      const [settingsRes, scansRes] = await Promise.all([
        fetchSettings(),
        fetchScans({ limit: 5 }),
      ]);
      setMaxFileSizeMb(settingsRes.maxFileSizeMb);
      setRecentScans(scansRes.items);
    } catch {
      // Quietly handle initial load hiccup; upload error surface stays clear
    } finally {
      setLoadingRecent(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  const handleSelectFile = (file: File | null) => {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validationError = validateClientFile(file, maxFileSizeMb);
    if (validationError) {
      setSelectedFile(null);
      setError(validationError);
      return;
    }
    setSelectedFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (scanPhase !== 'idle') return;
    const file = e.dataTransfer.files?.[0] ?? null;
    handleSelectFile(file);
  };

  const handleScan = async () => {
    if (!selectedFile || scanPhase !== 'idle') return;
    setError(null);
    setProgress(0);
    setScanPhase('uploading');

    try {
      const result = await uploadFileForScan({
        file: selectedFile,
        onProgress: (pct, phase) => {
          setProgress(pct);
          setScanPhase(phase);
        },
        onRegisterAbort: (fn) => {
          abortUploadRef.current = fn;
        },
      });

      abortUploadRef.current = null;
      setScanPhase('idle');
      setProgress(0);

      if (result.persisted) {
        navigate(`/results/${encodeURIComponent(result.id)}`, {
          state: { scan: result },
        });
      } else {
        navigate('/results/ephemeral', {
          state: { scan: result },
        });
      }
    } catch (err) {
      abortUploadRef.current = null;
      setScanPhase('idle');
      setProgress(0);
      if (err instanceof ApiError && err.status === -1) {
        setError('Scan cancelled.');
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to scan this file. Please try again.'
        );
      }
    }
  };

  const handleCancel = () => {
    abortUploadRef.current?.();
  };

  const isBusy = scanPhase !== 'idle';

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="space-y-12"
    >
      {/* Hero heading */}
      <section className="max-w-2xl space-y-3">
        <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900">
          Know what your files reveal.
        </h1>
        <p className="text-base text-slate-600 leading-relaxed">
          Scan your documents and images to discover hidden personal information.
        </p>
      </section>

      {/* Primary Upload Panel */}
      <section aria-label="Upload file for metadata scan" className="space-y-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!isBusy) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`bg-white rounded-xl border-2 border-dashed transition-colors duration-150 px-6 py-12 sm:py-16 text-center shadow-xs ${
            isDragging
              ? 'border-indigo-600 bg-indigo-50/40'
              : 'border-slate-300 hover:border-slate-400'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept={SUPPORTED_EXTENSIONS.join(',')}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              handleSelectFile(file);
              e.target.value = '';
            }}
          />

          <div className="mx-auto max-w-md flex flex-col items-center space-y-4">
            <div className="h-12 w-12 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center">
              <UploadCloud className="h-6 w-6" aria-hidden="true" />
            </div>

            {!selectedFile ? (
              <>
                <div className="space-y-1.5">
                  <p className="text-base font-medium text-slate-900">
                    Drag files here
                  </p>
                  <p className="text-sm text-slate-500">
                    or browse from your computer
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 transition-colors duration-150 whitespace-nowrap"
                >
                  Browse files
                </button>
              </>
            ) : (
              <div className="w-full max-w-sm bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex items-center justify-between gap-3 text-left">
                <div className="flex items-center gap-3 min-w-0">
                  <FileText className="h-5 w-5 text-indigo-700 shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">
                      {selectedFile.name}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {formatBytes(selectedFile.size)}
                    </p>
                  </div>
                </div>
                {!isBusy && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFile(null);
                      setError(null);
                    }}
                    aria-label="Remove selected file"
                    className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            )}

            <p className="text-xs text-slate-500">
              Supported: {SUPPORTED_TYPE_LABELS.join(', ')} · Up to {maxFileSizeMb} MB
            </p>

            {/* Upload / scan progress */}
            {isBusy && (
              <div className="w-full max-w-sm space-y-2 pt-2">
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-700" />
                    {scanPhase === 'uploading' ? 'Uploading file…' : 'Analyzing metadata…'}
                  </span>
                  <span className="font-mono tabular-nums">{progress}%</span>
                </div>
                <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-700 transition-all duration-150 ease-out"
                    style={{ width: `${Math.max(progress, scanPhase === 'scanning' ? 100 : 4)}%` }}
                  />
                </div>
              </div>
            )}

            <div className="pt-2 flex items-center gap-3">
              <button
                type="button"
                onClick={handleScan}
                disabled={!selectedFile || isBusy}
                className="px-6 py-2.5 text-sm font-medium rounded-lg bg-indigo-700 text-white hover:bg-indigo-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap"
              >
                {isBusy ? 'Scanning…' : 'Scan File'}
              </button>

              {isBusy && (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="px-4 py-2.5 text-sm font-medium rounded-lg text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition-colors whitespace-nowrap"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
      </section>

      {/* Recent Scans */}
      <section aria-label="Recent scans" className="space-y-4">
        <div className="flex items-baseline justify-between gap-4 border-b border-slate-200 pb-3">
          <h2 className="text-base font-semibold text-slate-900">Recent scans</h2>
          <Link
            to="/history"
            className="inline-flex items-center gap-1 text-sm text-indigo-700 hover:text-indigo-800 font-medium whitespace-nowrap"
          >
            View all history
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>

        {loadingRecent ? (
          <div className="divide-y divide-slate-200">
            {[1, 2, 3].map((i) => (
              <div key={i} className="py-3.5 flex items-center justify-between gap-4">
                <div className="h-4 w-48 bg-slate-200 rounded animate-pulse" />
                <div className="h-4 w-24 bg-slate-200 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : recentScans.length === 0 ? (
          <p className="py-6 text-sm text-slate-500">
            No scans yet. Upload a document or photo above to see what metadata it contains.
          </p>
        ) : (
          <div className="divide-y divide-slate-200">
            {recentScans.map((item) => (
              <Link
                key={item.id}
                to={`/results/${encodeURIComponent(item.id)}`}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-white px-2 -mx-2 rounded-lg transition-colors duration-150"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 truncate">
                    {item.fileName}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {item.fileType}
                    <span aria-hidden="true"> · </span>
                    {formatBytes(item.fileSize)}
                    <span aria-hidden="true"> · </span>
                    {item.metadataCount} field{item.metadataCount === 1 ? '' : 's'}
                    <span aria-hidden="true"> · </span>
                    {formatRelativeDate(item.createdAt)}
                  </p>
                </div>
                <RiskLabel level={item.riskLevel} />
              </Link>
            ))}
          </div>
        )}
      </section>
    </motion.div>
  );
}
