import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Plus,
  Radio,
  Trash2,
  Video,
} from 'lucide-react';
import { EdgeCameraInfo, Student } from '../types';
import {
  assembleEdgeAgentZip,
  renderEdgeAgentConfigYaml,
} from '../utils/edgeAgentPackage';

interface EdgeAgentPanelProps {
  authToken: string;
  students: Student[];
  cameras: EdgeCameraInfo[];
  activeEdgeCameraId: string | null;
  onSelectEdgeCamera: (cameraId: string) => void;
  onCamerasChanged: () => void;
}

export const EdgeAgentPanel: React.FC<EdgeAgentPanelProps> = ({
  authToken,
  students,
  cameras,
  activeEdgeCameraId,
  onSelectEdgeCamera,
  onCamerasChanged,
}) => {
  const [name, setName] = useState('Class 10A Front Camera');
  const [rtspUrl, setRtspUrl] = useState(
    'rtsp://admin:pass@192.168.1.245:554/cam/realmonitor?channel=1&subtype=0'
  );
  const [direction, setDirection] = useState<'ENTRY' | 'EXIT' | 'BIDIRECTIONAL'>('ENTRY');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  // Keep freshly created/rotated device keys strictly in component memory for this session
  const [sessionKeys, setSessionKeys] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const downloadZipForCamera = async (cam: EdgeCameraInfo, plainKey: string) => {
    const resp = await fetch('/api/v1/edge-agent/template-files', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const data = (await resp.json().catch(() => null)) as {
      files?: Record<string, string>;
      error?: string;
    } | null;

    if (!resp.ok || !data?.files) {
      throw new Error(data?.error || 'Could not load Edge Agent package files.');
    }

    const configYaml = renderEdgeAgentConfigYaml({
      apiBase: window.location.origin,
      cameraId: cam.cameraId,
      deviceKey: plainKey,
      rtspUrl: cam.rtspUrl,
      direction: cam.direction,
      liveViewIntervalSeconds: 3,
    });

    const { blob, bundledPhotoCount, fileCount } = await assembleEdgeAgentZip({
      templateFiles: data.files,
      configYaml,
      students,
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `trishul-edge-agent-${cam.cameraId.toLowerCase()}.zip`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);

    setStatusMsg(
      `Downloaded unified Edge Agent (.ZIP) with ${fileCount} agent scripts & config.yaml` +
        (bundledPhotoCount > 0
          ? ` + ${bundledPhotoCount} enrolled student photo(s) in faces/.`
          : '. Add <StudentID>.jpg files to faces/, run install.bat → enroll.bat → start.bat.')
    );
  };

  const handleAddAndDownload = async (autoDownload: boolean) => {
    setError('');
    setStatusMsg('');
    setBusy(true);
    try {
      const resp = await fetch('/api/v1/cameras', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          name: name.trim() || 'Classroom Camera',
          rtspUrl: rtspUrl.trim() || '0',
          direction,
        }),
      });
      const data = (await resp.json().catch(() => null)) as {
        camera?: EdgeCameraInfo;
        deviceKey?: string;
        error?: string;
      } | null;

      if (!resp.ok || !data?.camera || !data.deviceKey) {
        setError(data?.error || 'Could not register camera.');
        return;
      }

      setSessionKeys((prev) => ({
        ...prev,
        [data.camera!.cameraId]: data.deviceKey!,
      }));
      onCamerasChanged();
      onSelectEdgeCamera(data.camera.cameraId);

      if (autoDownload) {
        await downloadZipForCamera(data.camera, data.deviceKey);
      } else {
        setStatusMsg(
          `Registered ${data.camera.name} (${data.camera.cameraId}). Click Download Edge Agent (.ZIP) to get your ready-to-run folder.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Camera setup failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadExisting = async (cam: EdgeCameraInfo, forceRotate: boolean) => {
    setError('');
    setStatusMsg('');
    setBusy(true);
    try {
      let plainKey = !forceRotate ? sessionKeys[cam.cameraId] : undefined;

      if (!plainKey) {
        const resp = await fetch(
          `/api/v1/cameras/${encodeURIComponent(cam.cameraId)}/rotate-key`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({}),
          }
        );
        const data = (await resp.json().catch(() => null)) as {
          camera?: EdgeCameraInfo;
          deviceKey?: string;
          error?: string;
        } | null;
        if (!resp.ok || !data?.deviceKey) {
          throw new Error(data?.error || 'Could not generate a device key for download.');
        }
        plainKey = data.deviceKey;
        setSessionKeys((prev) => ({ ...prev, [cam.cameraId]: plainKey! }));
        onCamerasChanged();
      }

      await downloadZipForCamera(cam, plainKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCamera = async (cameraId: string) => {
    setError('');
    setBusy(true);
    try {
      const resp = await fetch(`/api/v1/cameras/${encodeURIComponent(cameraId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!resp.ok) {
        throw new Error('Could not remove camera.');
      }
      onCamerasChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyKey = async (cameraId: string, key: string) => {
    try {
      await navigator.clipboard.writeText(key);
      setCopiedId(cameraId);
      window.setTimeout(() => setCopiedId((cur) => (cur === cameraId ? null : cur)), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Unified Trishul Edge Agent (CCTV / Live Camera)
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Download one ready-to-run agent package with Python InsightFace AI, all Windows scripts
            (<span className="font-mono">install.bat</span>, <span className="font-mono">enroll.bat</span>,{' '}
            <span className="font-mono">start.bat</span>, <span className="font-mono">diagnose.bat</span>), and
            auto-configured <span className="font-mono">config.yaml</span>. Running the agent automatically turns on Live Monitor.
          </p>
        </div>
      </div>

      {/* Add Camera + One-Click Download Form */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
        <div className="sm:col-span-3">
          <label htmlFor="edge-cam-name" className="mb-1 block text-xs font-semibold text-slate-600">
            Classroom / Camera Name
          </label>
          <input
            id="edge-cam-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Class 10A Front Cam"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
          />
        </div>

        <div className="sm:col-span-6">
          <label htmlFor="edge-cam-rtsp" className="mb-1 block text-xs font-semibold text-slate-600">
            RTSP Stream URL (or &quot;0&quot; for PC Webcam)
          </label>
          <div className="relative">
            <Video
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="edge-cam-rtsp"
              type="text"
              value={rtspUrl}
              onChange={(e) => setRtspUrl(e.target.value)}
              placeholder="rtsp://admin:pass@192.168.1.245:554/cam/realmonitor?channel=1&subtype=0"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-3 font-mono text-xs text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
            />
          </div>
        </div>

        <div className="sm:col-span-3">
          <label htmlFor="edge-cam-dir" className="mb-1 block text-xs font-semibold text-slate-600">
            Direction
          </label>
          <select
            id="edge-cam-dir"
            value={direction}
            onChange={(e) => setDirection(e.target.value as 'ENTRY' | 'EXIT' | 'BIDIRECTIONAL')}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-[#1E3A8A] focus:outline-none"
          >
            <option value="ENTRY">ENTRY (Marks Present)</option>
            <option value="EXIT">EXIT (Logs Exit Only)</option>
            <option value="BIDIRECTIONAL">BIDIRECTIONAL</option>
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleAddAndDownload(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1E3A8A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#172E6E] disabled:opacity-60 transition-colors"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{busy ? 'Building Package...' : 'Add Camera & Download Edge Agent (.ZIP)'}</span>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleAddAndDownload(false)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
        >
          <Plus className="h-3.5 w-3.5 text-[#1E3A8A]" aria-hidden="true" />
          <span>Register Camera Only</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      {statusMsg && (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
          {statusMsg}
        </div>
      )}

      {/* Registered Edge Cameras */}
      {cameras.length > 0 && (
        <div className="space-y-2 border-t border-slate-200 pt-3">
          <p className="text-xs font-semibold text-slate-700">
            Registered Edge Cameras ({cameras.length})
          </p>
          <div className="space-y-2">
            {cameras.map((cam) => {
              const isSelected = activeEdgeCameraId === cam.cameraId;
              const sessionKey = sessionKeys[cam.cameraId];
              return (
                <div
                  key={cam.cameraId}
                  data-testid={`edge-camera-row-${cam.cameraId}`}
                  className={`flex flex-col gap-2.5 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between ${
                    cam.isLive
                      ? 'border-emerald-200 bg-emerald-50/40'
                      : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${
                          cam.isLive
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        <Radio className="h-3 w-3" aria-hidden="true" />
                        <span>{cam.isLive ? 'LIVE' : 'OFFLINE'}</span>
                      </span>
                      <span className="text-xs font-semibold text-slate-900">{cam.name}</span>
                      <span className="font-mono text-[11px] text-slate-500">{cam.cameraId}</span>
                      {cam.isLive && (
                        <span className="font-mono text-[11px] text-emerald-700 tabular-nums">
                          {cam.fps.toFixed(1)} FPS
                        </span>
                      )}
                    </div>
                    <p className="truncate font-mono text-[11px] text-slate-500">{cam.rtspUrl}</p>
                    {sessionKey && (
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-slate-600">
                          Key: {sessionKey.slice(0, 8)}••••{sessionKey.slice(-6)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyKey(cam.cameraId, sessionKey)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                        >
                          {copiedId === cam.cameraId ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy Key</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {cam.isLive && !isSelected && (
                      <button
                        type="button"
                        onClick={() => onSelectEdgeCamera(cam.cameraId)}
                        className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        Show Live Feed
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDownloadExisting(cam, !sessionKey)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-60"
                    >
                      <Download className="h-3.5 w-3.5 text-[#1E3A8A]" aria-hidden="true" />
                      <span>Download Agent (.ZIP)</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDownloadExisting(cam, true)}
                      title="Issue a fresh device key and re-download agent"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      <span>New Key</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteCamera(cam.cameraId)}
                      aria-label={`Remove ${cam.name}`}
                      className="rounded-lg border border-red-200 bg-white p-1.5 text-red-600 hover:bg-red-50 disabled:opacity-60"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
