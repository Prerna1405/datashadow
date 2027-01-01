import { motion } from 'framer-motion';
import {
  AlertCircle,
  ExternalLink,
  FileDown,
  Search,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RiskLabel } from '../components/RiskLabel.tsx';
import { deleteScanById, fetchScans } from '../lib/api.ts';
import { formatBytes, formatDateTime } from '../lib/format.ts';
import type { ScanSummaryItem } from '../types.ts';

const RISK_FILTERS = ['All', 'High', 'Medium', 'Low'] as const;

export function ScanHistoryPage() {
  const [items, setItems] = useState<ScanSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState<(typeof RISK_FILTERS)[number]>('All');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchScans({
        limit: 100,
        risk: riskFilter,
        q: search,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load scan history.');
    } finally {
      setLoading(false);
    }
  }, [riskFilter, search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadHistory();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadHistory]);

  const handleDelete = async (id: string) => {
    try {
      await deleteScanById(id);
      setConfirmDeleteId(null);
      setItems((prev) => prev.filter((item) => item.id !== id));
      setTotal((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete scan record.');
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="space-y-8"
    >
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900">
          Scan history
        </h1>
        <p className="text-sm text-slate-600">
          Original uploaded files are not retained. Only scan summaries are saved here while history is enabled in Settings.
        </p>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by file name…"
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/60 rounded-lg w-fit">
          {RISK_FILTERS.map((level) => (
            <button
              key={level}
              type="button"
              onClick={() => setRiskFilter(level)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                riskFilter === level
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {level}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* History Table */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100 px-6">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="py-4 flex items-center justify-between gap-4">
                <div className="h-4 w-56 bg-slate-200 rounded animate-pulse" />
                <div className="h-4 w-28 bg-slate-200 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="px-6 py-16 text-center space-y-3">
            <p className="text-base font-medium text-slate-900">
              {search || riskFilter !== 'All'
                ? 'No matching scans found'
                : 'No scan history yet'}
            </p>
            <p className="text-sm text-slate-500">
              {search || riskFilter !== 'All'
                ? 'Try clearing your search or selecting a different risk level.'
                : 'Scan a document or image on the Dashboard to inspect its metadata.'}
            </p>
            {!search && riskFilter === 'All' && (
              <div className="pt-2">
                <Link
                  to="/"
                  className="inline-flex px-4 py-2 text-sm font-medium rounded-lg bg-indigo-700 text-white hover:bg-indigo-800 transition-colors"
                >
                  Scan a file
                </Link>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                  <th className="py-3 px-5">File name</th>
                  <th className="py-3 px-3 whitespace-nowrap">Type</th>
                  <th className="py-3 px-3 whitespace-nowrap">Scan date</th>
                  <th className="py-3 px-3 whitespace-nowrap text-right">Fields</th>
                  <th className="py-3 px-3 whitespace-nowrap">Risk</th>
                  <th className="py-3 px-5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-5 max-w-xs">
                      <Link
                        to={`/results/${encodeURIComponent(item.id)}`}
                        className="font-medium text-slate-900 hover:text-indigo-700 truncate block"
                      >
                        {item.fileName}
                      </Link>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {formatBytes(item.fileSize)}
                        {item.hasCleaning ? ' · Cleaned copy created' : ''}
                      </span>
                    </td>
                    <td className="py-3.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                      {item.fileType}
                    </td>
                    <td className="py-3.5 px-3 text-xs text-slate-600 whitespace-nowrap tabular-nums">
                      {formatDateTime(item.createdAt)}
                    </td>
                    <td className="py-3.5 px-3 text-xs font-mono text-slate-700 text-right tabular-nums">
                      {item.metadataCount}
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <RiskLabel level={item.riskLevel} />
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      {confirmDeleteId === item.id ? (
                        <span className="inline-flex items-center gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => handleDelete(item.id)}
                            className="font-medium text-red-700 hover:underline"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="text-slate-500 hover:text-slate-800"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <Link
                            to={`/results/${encodeURIComponent(item.id)}`}
                            aria-label={`View report for ${item.fileName}`}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 transition-colors"
                          >
                            <ExternalLink className="h-4 w-4" />
                          </Link>
                          <a
                            href={`/api/scans/${encodeURIComponent(item.id)}/report`}
                            aria-label={`Download PDF report for ${item.fileName}`}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                          >
                            <FileDown className="h-4 w-4" />
                          </a>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            aria-label={`Delete record for ${item.fileName}`}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50 transition-colors"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {!loading && items.length > 0 && (
        <p className="text-xs text-slate-500 tabular-nums">
          Showing {items.length} of {total} scan record{total === 1 ? '' : 's'}.
        </p>
      )}
    </motion.div>
  );
}
