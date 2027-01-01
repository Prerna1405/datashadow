import { motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Eraser,
  FileDown,
  Loader2,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { CleanMetadataPanel } from '../components/CleanMetadataPanel.tsx';
import { RiskLabel } from '../components/RiskLabel.tsx';
import {
  discardTempFile,
  downloadPdfReport,
  fetchScanById,
} from '../lib/api.ts';
import { formatBytes, formatDateTime } from '../lib/format.ts';
import {
  RISK_DISCLAIMER,
  type CleaningSummary,
  type MetadataField,
  type MetadataGroup,
  type ScanRecordDTO,
} from '../types.ts';

const GROUPS: MetadataGroup[] = [
  'Personal Information',
  'Document Information',
  'Technical Information',
];

function MetadataRow({ field }: { field: MetadataField }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 sm:gap-8">
      <div className="sm:w-52 shrink-0">
        <p className="text-sm font-medium text-slate-900">{field.label}</p>
        <p className="text-xs text-slate-500 mt-0.5">{field.source}</p>
      </div>

      <div className="flex-1 min-w-0 space-y-1">
        <div className="flex items-start justify-between gap-3">
          <p className="text-sm font-mono text-slate-900 break-words tabular-nums">
            {field.value}
          </p>
          <button
            type="button"
            onClick={handleCopy}
            aria-label={`Copy ${field.label} value`}
            className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-700 whitespace-nowrap shrink-0 py-0.5 px-1.5 rounded transition-colors"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                <span className="text-emerald-700">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy
              </>
            )}
          </button>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">{field.explanation}</p>
        <p className="text-xs text-slate-500">
          Privacy relevance: <span className="text-slate-700">{field.privacyRelevance}</span>
        </p>
      </div>
    </div>
  );
}

export function ScanResultsPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const stateScan = (location.state as { scan?: ScanRecordDTO } | null)?.scan ?? null;

  const [scan, setScan] = useState<ScanRecordDTO | null>(
    stateScan && (id === 'ephemeral' || stateScan.id === id) ? stateScan : null
  );
  const [loading, setLoading] = useState(!scan);
  const [error, setError] = useState<string | null>(null);
  const [cleanOpen, setCleanOpen] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [discardedTemp, setDiscardedTemp] = useState(false);

  const loadScan = useCallback(async () => {
    if (!id || id === 'ephemeral') {
      if (!stateScan) {
        setError('This temporary report is no longer available. Scan the file again from the Dashboard.');
      }
      setLoading(false);
      return;
    }

    if (stateScan && stateScan.id === id) {
      setScan(stateScan);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const fetched = await fetchScanById(id);
      setScan(fetched);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load scan report.');
    } finally {
      setLoading(false);
    }
  }, [id, stateScan]);

  useEffect(() => {
    void loadScan();
  }, [loadScan]);

  const handleExportPdf = async () => {
    if (!scan) return;
    setExportingPdf(true);
    setError(null);
    try {
      await downloadPdfReport(scan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate PDF report.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleDiscardTemp = async () => {
    if (!scan?.tempToken) return;
    await discardTempFile(scan.tempToken);
    setScan({ ...scan, tempToken: null, tempExpiresAt: null });
    setDiscardedTemp(true);
  };

  const handleCleaned = (summary: CleaningSummary, updatedScan?: ScanRecordDTO) => {
    if (updatedScan) {
      setScan({
        ...updatedScan,
        tempToken: scan?.tempToken ?? updatedScan.tempToken,
      });
    } else if (scan) {
      setScan({ ...scan, cleaningHistory: summary });
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-5 w-32 bg-slate-200 rounded animate-pulse" />
        <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error && !scan) {
    return (
      <div className="space-y-6 max-w-xl">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Dashboard
        </Link>
        <div className="p-6 rounded-xl bg-white border border-slate-200 space-y-3">
          <div className="flex items-center gap-2 text-red-700 font-medium text-sm">
            <AlertCircle className="h-4 w-4" />
            Report unavailable
          </div>
          <p className="text-sm text-slate-600">{error}</p>
        </div>
      </div>
    );
  }

  if (!scan) return null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="space-y-8"
    >
      <div>
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Scan another file
        </Link>
      </div>

      {/* File summary header */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
          <div className="min-w-0 space-y-2">
            <h1 className="text-2xl font-semibold text-slate-900 break-words">
              {scan.fileName}
            </h1>
            <p className="text-sm text-slate-500 tabular-nums">
              {scan.fileType}
              <span aria-hidden="true"> · </span>
              {formatBytes(scan.fileSize)}
              <span aria-hidden="true"> · </span>
              Status: {scan.scanStatus}
              <span aria-hidden="true"> · </span>
              {scan.metadataCount} field{scan.metadataCount === 1 ? '' : 's'} discovered
              <span aria-hidden="true"> · </span>
              {formatDateTime(scan.createdAt)}
            </p>
            {!scan.persisted && (
              <p className="text-xs text-slate-500">
                Scan history is disabled in Settings. This report is only visible during this session.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setCleanOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-indigo-700 text-white hover:bg-indigo-800 transition-colors whitespace-nowrap"
            >
              <Eraser className="h-4 w-4" aria-hidden="true" />
              Clean Metadata
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={exportingPdf}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {exportingPdf ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <FileDown className="h-4 w-4" aria-hidden="true" />
              )}
              Download PDF
            </button>
          </div>
        </div>

        {/* Risk summary */}
        <div className="pt-5 border-t border-slate-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <RiskLabel level={scan.riskLevel} size="md" />
            {scan.tempToken && !discardedTemp && (
              <button
                type="button"
                onClick={handleDiscardTemp}
                className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-red-700 transition-colors whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Discard temporary file copy
              </button>
            )}
            {discardedTemp && (
              <span className="text-xs text-slate-500">
                Temporary working copy deleted from server.
              </span>
            )}
          </div>
          <p className="text-sm text-slate-800 leading-relaxed">{scan.riskSummary}</p>
          {scan.riskReasons.length > 0 && (
            <ul className="text-xs text-slate-600 space-y-1 list-disc list-inside">
              {scan.riskReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          )}
          <p className="text-xs text-slate-500 pt-1">{RISK_DISCLAIMER}</p>
        </div>

        {scan.warnings.length > 0 && (
          <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
            {scan.warnings.map((w, idx) => (
              <p key={idx}>{w}</p>
            ))}
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
            {error}
          </div>
        )}
      </section>

      {/* Previous / Latest Cleaning Summary */}
      {scan.cleaningHistory && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">Last cleaning summary</h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {formatDateTime(scan.cleaningHistory.cleanedAt)}
            </span>
          </div>
          <p className="text-sm text-slate-700 tabular-nums">
            Removed <span className="font-semibold">{scan.cleaningHistory.removedCount}</span> field
            {scan.cleaningHistory.removedCount === 1 ? '' : 's'}
            <span aria-hidden="true"> · </span>
            <span className="font-semibold">{scan.cleaningHistory.remainingCount}</span> remaining
            <span aria-hidden="true"> · </span>
            {formatBytes(scan.cleaningHistory.originalFileSize)} →{' '}
            {formatBytes(scan.cleaningHistory.cleanedFileSize)}
            <span aria-hidden="true"> · </span>
            Risk: {scan.cleaningHistory.originalRiskLevel} → {scan.cleaningHistory.cleanedRiskLevel}
          </p>
        </section>
      )}

      {/* Three Metadata Groups */}
      {scan.metadata.length === 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
          <p className="text-base font-medium text-slate-900">No metadata discovered</p>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            This file did not contain readable embedded metadata in the supported sections.
          </p>
        </section>
      ) : (
        <div className="space-y-10">
          {GROUPS.map((group) => {
            const fields = scan.metadata.filter((m) => m.group === group);
            if (fields.length === 0) return null;
            return (
              <section key={group} className="space-y-1">
                <div className="flex items-baseline justify-between border-b border-slate-300 pb-2.5">
                  <h2 className="text-lg font-semibold text-slate-900">{group}</h2>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {fields.length} field{fields.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="divide-y divide-slate-200">
                  {fields.map((field) => (
                    <MetadataRow key={field.id} field={field} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <CleanMetadataPanel
        scan={scan}
        isOpen={cleanOpen}
        onClose={() => setCleanOpen(false)}
        onCleaned={handleCleaned}
      />
    </motion.div>
  );
}
