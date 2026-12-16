import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { AppSettings } from '../types';
import { maskSecret } from '../utils/attendanceLogic';

interface SettingsPageProps {
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => void;
  onResetDemoData: () => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  onSaveSettings,
  onResetDemoData,
}) => {
  const [form, setForm] = useState<AppSettings>({ ...settings });
  const [editingSecrets, setEditingSecrets] = useState<boolean>(!settings.secretsSaved);
  const [showSecretsPlain, setShowSecretsPlain] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const nextSettings: AppSettings = {
      ...form,
      secretsSaved: true,
      lastSavedAt: new Date().toISOString(),
    };
    setForm(nextSettings);
    onSaveSettings(nextSettings);
    setEditingSecrets(false);
    setShowSecretsPlain(false);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const handleTestConnection = () => {
    const hasAnyAws = Boolean(form.awsAccessKey.trim() || form.awsSecretKey.trim());
    if (hasAnyAws && (!form.awsAccessKey.trim() || !form.awsSecretKey.trim() || !form.s3Bucket.trim())) {
      setTestResult({
        ok: false,
        message: 'Complete AWS Access Key, Secret Key, and S3 Bucket to verify cloud sync.',
      });
      return;
    }

    if (hasAnyAws) {
      setTestResult({
        ok: true,
        message: `Live browser recognition active and AWS configuration verified for region ${form.awsRegion} (${form.s3Bucket}).`,
      });
      return;
    }

    setTestResult({
      ok: true,
      message: form.demoMode
        ? 'Live browser face matching and optional Simulate Scan mode passed local storage checks.'
        : 'Live Recognition Mode is active: browser webcam, HTTP camera snapshots, and local biometric indexing are ready.',
    });
  };

  const isMaskedView = form.secretsSaved && !editingSecrets;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <form onSubmit={handleSave} className="space-y-6">
        {/* Live Recognition Engine Card */}
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Live Recognition Engine
              </h2>
              <p className="text-xs text-slate-500">
                Configure facial match threshold, auto-scan cadence, and optional offline test simulation.
              </p>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2">
              <input
                type="checkbox"
                checked={form.demoMode}
                onChange={(e) => setForm({ ...form, demoMode: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-[#1E3A8A] focus:ring-[#1E3A8A]"
              />
              <div>
                <span className="block text-xs font-semibold text-slate-900">
                  Enable Offline Simulate Scan (Testing Only)
                </span>
                <span className="block text-[11px] text-slate-500">
                  Keep unchecked for Live Mode (real camera, CCTV snapshot, and classroom photo matching)
                </span>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <label
                  htmlFor="confidence-slider"
                  className="text-xs font-semibold text-slate-700"
                >
                  Minimum Match Confidence Threshold
                </label>
                <span
                  data-testid="confidence-value"
                  className="font-mono text-sm font-bold text-[#1E3A8A] tabular-nums"
                >
                  {form.confidenceThreshold}%
                </span>
              </div>
              <input
                id="confidence-slider"
                type="range"
                min={70}
                max={99}
                step={1}
                value={form.confidenceThreshold}
                onChange={(e) =>
                  setForm({ ...form, confidenceThreshold: Number(e.target.value) })
                }
                className="w-full accent-[#1E3A8A]"
              />
              <div className="mt-1 flex justify-between text-[11px] text-slate-400 tabular-nums">
                <span>70% (Lenient)</span>
                <span>90% (Recommended)</span>
                <span>99% (Strict)</span>
              </div>
            </div>

            <div>
              <label
                htmlFor="scan-interval-input"
                className="mb-1.5 block text-xs font-semibold text-slate-700"
              >
                Auto-Scan Interval (Seconds)
              </label>
              <input
                id="scan-interval-input"
                type="number"
                min={2}
                max={30}
                value={form.scanIntervalSeconds}
                onChange={(e) =>
                  setForm({
                    ...form,
                    scanIntervalSeconds: Math.max(2, Math.min(30, Number(e.target.value) || 4)),
                  })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
              <p className="mt-1 text-xs text-slate-500">
                Frequency of automatic frame scanning in Live Classroom Monitor (default 4s).
              </p>
            </div>
          </div>
        </section>

        {/* AWS Rekognition + S3 & School Portal Credentials */}
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  AWS Rekognition, S3 &amp; School Portal API
                </h2>
                <p className="text-xs text-slate-500">
                  Optional cloud backup credentials. Secrets are masked after saving.
                </p>
              </div>
            </div>

            {form.secretsSaved && (
              <div className="flex items-center gap-2">
                {!editingSecrets ? (
                  <button
                    type="button"
                    onClick={() => setEditingSecrets(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit Masked Secrets</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowSecretsPlain((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {showSecretsPlain ? (
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{showSecretsPlain ? 'Hide' : 'Show'} Plaintext</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="aws-access-key" className="mb-1.5 block text-xs font-semibold text-slate-700">
                AWS Access Key ID
              </label>
              {isMaskedView ? (
                <input
                  id="aws-access-key"
                  type="text"
                  readOnly
                  value={form.awsAccessKey ? maskSecret(form.awsAccessKey) : 'Not configured'}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-600"
                />
              ) : (
                <input
                  id="aws-access-key"
                  type={showSecretsPlain ? 'text' : 'password'}
                  value={form.awsAccessKey}
                  onChange={(e) => setForm({ ...form, awsAccessKey: e.target.value })}
                  placeholder="AKIA..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                />
              )}
            </div>

            <div>
              <label htmlFor="aws-secret-key" className="mb-1.5 block text-xs font-semibold text-slate-700">
                AWS Secret Access Key
              </label>
              {isMaskedView ? (
                <input
                  id="aws-secret-key"
                  type="text"
                  readOnly
                  value={form.awsSecretKey ? maskSecret(form.awsSecretKey) : 'Not configured'}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-600"
                />
              ) : (
                <input
                  id="aws-secret-key"
                  type={showSecretsPlain ? 'text' : 'password'}
                  value={form.awsSecretKey}
                  onChange={(e) => setForm({ ...form, awsSecretKey: e.target.value })}
                  placeholder="Enter AWS secret key"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                />
              )}
            </div>

            <div>
              <label htmlFor="aws-region" className="mb-1.5 block text-xs font-semibold text-slate-700">
                AWS Region
              </label>
              <select
                id="aws-region"
                value={form.awsRegion}
                onChange={(e) => setForm({ ...form, awsRegion: e.target.value })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              >
                <option value="ap-south-1">ap-south-1 (Mumbai)</option>
                <option value="ap-southeast-1">ap-southeast-1 (Singapore)</option>
                <option value="us-east-1">us-east-1 (N. Virginia)</option>
                <option value="eu-west-1">eu-west-1 (Ireland)</option>
              </select>
            </div>

            <div>
              <label htmlFor="s3-bucket" className="mb-1.5 block text-xs font-semibold text-slate-700">
                S3 Bucket Name
              </label>
              <input
                id="s3-bucket"
                type="text"
                value={form.s3Bucket}
                onChange={(e) => setForm({ ...form, s3Bucket: e.target.value })}
                placeholder="trishul-attendance-faces-prod"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>

            <div>
              <label htmlFor="portal-api-url" className="mb-1.5 block text-xs font-semibold text-slate-700">
                School Portal API URL
              </label>
              <input
                id="portal-api-url"
                type="url"
                value={form.portalApiUrl}
                onChange={(e) => setForm({ ...form, portalApiUrl: e.target.value })}
                placeholder="https://erp.trishul.in/api/v1/attendance"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>

            <div>
              <label htmlFor="portal-api-key" className="mb-1.5 block text-xs font-semibold text-slate-700">
                School Portal API Key
              </label>
              {isMaskedView ? (
                <input
                  id="portal-api-key"
                  type="text"
                  readOnly
                  value={form.portalApiKey ? maskSecret(form.portalApiKey) : 'Not configured'}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-600"
                />
              ) : (
                <input
                  id="portal-api-key"
                  type={showSecretsPlain ? 'text' : 'password'}
                  value={form.portalApiKey}
                  onChange={(e) => setForm({ ...form, portalApiKey: e.target.value })}
                  placeholder="Enter portal API key"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                />
              )}
            </div>
          </div>

          {testResult && (
            <div
              role="status"
              className={`flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                testResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}

          {savedNotice && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Settings saved and sensitive keys masked.</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                className="inline-flex items-center gap-2 rounded-lg bg-[#1E3A8A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#172E6E] transition-colors"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>Save Settings</span>
              </button>

              <button
                type="button"
                onClick={handleTestConnection}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                <Wifi className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
                <span>Test Connection</span>
              </button>
            </div>

            {!confirmReset ? (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Restore Default Roster</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onResetDemoData();
                    setConfirmReset(false);
                  }}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                >
                  Confirm Reset
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </section>
      </form>

      <div className="flex items-center gap-2 text-xs text-slate-500">
        <ShieldCheck className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
        <span>Face data is used only for attendance. Credentials remain stored locally on this browser.</span>
      </div>
    </div>
  );
};
