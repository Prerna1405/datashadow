import { motion } from 'framer-motion';
import { AlertCircle, Check, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  clearAllScans,
  clearAllTempFilesApi,
  fetchSettings,
  updateSettings,
} from '../lib/api.ts';
import type { AppSettingsDTO } from '../types.ts';

const SIZE_OPTIONS = [5, 10, 25, 50];

export function SettingsPage() {
  const [settings, setSettings] = useState<AppSettingsDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  useEffect(() => {
    fetchSettings()
      .then(setSettings)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load settings.'))
      .finally(() => setLoading(false));
  }, []);

  const flashNotice = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(null), 2600);
  };

  const handlePatch = async (
    patch: Partial<Pick<AppSettingsDTO, 'saveHistory' | 'maxFileSizeMb' | 'autoCleanTempFiles'>>
  ) => {
    setError(null);
    try {
      const updated = await updateSettings(patch);
      setSettings(updated);
      flashNotice('Settings updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  const handleClearHistory = async () => {
    setError(null);
    try {
      const res = await clearAllScans();
      setConfirmClearHistory(false);
      flashNotice(`Deleted ${res.deletedCount} scan record${res.deletedCount === 1 ? '' : 's'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear scan history.');
    }
  };

  const handleClearTemp = async () => {
    setError(null);
    try {
      const res = await clearAllTempFilesApi();
      flashNotice(`Cleared ${res.removedCount} temporary file${res.removedCount === 1 ? '' : 's'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear temporary files.');
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl space-y-6">
        <div className="h-8 w-36 bg-slate-200 rounded animate-pulse" />
        <div className="h-56 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="max-w-2xl space-y-8"
    >
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900">
          Settings
        </h1>
        <p className="text-sm text-slate-600">
          Control how scan records and temporary working files are handled on this server.
        </p>
      </div>

      {error && (
        <div className="flex items-center gap-2 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-center gap-2 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
          <Check className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {settings && (
        <div className="bg-white border border-slate-200 rounded-xl shadow-xs divide-y divide-slate-200">
          {/* Save scan history */}
          <div className="p-6 flex items-start justify-between gap-6">
            <div className="space-y-1">
              <p className="text-sm font-medium text-slate-900">Save scan history</p>
              <p className="text-xs text-slate-500 leading-relaxed">
                Store extracted metadata summaries in the local SQLite database so you can revisit or export reports later. Original uploaded files are never stored.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.saveHistory}
              onClick={() => handlePatch({ saveHistory: !settings.saveHistory })}
              className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors duration-150 ${
                settings.saveHistory ? 'bg-indigo-700' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transform transition-transform duration-150 mt-0.5 ${
                  settings.saveHistory ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {/* Auto-clean temp files */}
          <div className="p-6 flex items-start justify-between gap-6">
            <div className="space-y-1">
              <p className="text-sm font-medium text-slate-900">
                Auto-delete cleaned downloads after transfer
              </p>
              <p className="text-xs text-slate-500 leading-relaxed">
                Immediately remove temporary cleaned files once downloaded. All temporary working files also expire automatically after {settings.tempFileTtlMinutes} minutes.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoCleanTempFiles}
              onClick={() =>
                handlePatch({ autoCleanTempFiles: !settings.autoCleanTempFiles })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors duration-150 ${
                settings.autoCleanTempFiles ? 'bg-indigo-700' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transform transition-transform duration-150 mt-0.5 ${
                  settings.autoCleanTempFiles ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {/* Max file size */}
          <div className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <label htmlFor="max-size-select" className="text-sm font-medium text-slate-900">
                Maximum upload size
              </label>
              <p className="text-xs text-slate-500">
                Server safety ceiling is {settings.serverMaxCeilingMb} MB per file.
              </p>
            </div>
            <select
              id="max-size-select"
              value={settings.maxFileSizeMb}
              onChange={(e) => handlePatch({ maxFileSizeMb: Number(e.target.value) })}
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-indigo-600 focus:outline-none tabular-nums"
            >
              {SIZE_OPTIONS.filter((mb) => mb <= settings.serverMaxCeilingMb).map((mb) => (
                <option key={mb} value={mb}>
                  {mb} MB
                </option>
              ))}
            </select>
          </div>

          {/* Data management */}
          <div className="p-6 space-y-4">
            <p className="text-sm font-medium text-slate-900">Data cleanup</p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleClearTemp}
                className="px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                Clear temporary files now
              </button>

              {!confirmClearHistory ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearHistory(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  Delete all scan history
                </button>
              ) : (
                <span className="inline-flex items-center gap-2 text-sm">
                  <button
                    type="button"
                    onClick={handleClearHistory}
                    className="px-3.5 py-2 font-medium rounded-lg bg-red-700 text-white hover:bg-red-800 transition-colors whitespace-nowrap"
                  >
                    Confirm delete all
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(false)}
                    className="px-3 py-2 text-slate-600 hover:text-slate-900"
                  >
                    Cancel
                  </button>
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Privacy notes */}
      <section className="space-y-2 text-xs text-slate-600 leading-relaxed">
        <h2 className="text-sm font-semibold text-slate-900">Privacy & local processing</h2>
        <p>
          Uploaded files are validated by actual binary content, analyzed locally on the DataShadow server, and never transmitted to external AI services or third-party cloud APIs.
        </p>
        <p>
          Extracted metadata values are not written to server logs. Risk levels are heuristic guidance based on field sensitivity rather than a guarantee of privacy or security.
        </p>
      </section>
    </motion.div>
  );
}
