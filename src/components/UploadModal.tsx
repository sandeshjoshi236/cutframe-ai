import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileVideo,
  Globe,
  Link2,
  Loader2,
  Play,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { authFetch } from '../lib/firebase.ts';
import { formatBytes, formatDuration } from '../lib/utils.ts';

const CHUNK_SIZE = 4 * 1024 * 1024; // Fallback chunk size for persistent Node hosts
const ALLOWED_EXTS = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'];

export type UploadModalTab = 'upload' | 'url';

interface UrlInspectResult {
  sourceType: 'direct' | 'youtube' | 'restricted' | 'unsupported';
  normalizedUrl: string;
  canImport: boolean;
  reason?: string;
  providerLabel: string;
  title: string;
  author?: string;
  thumbnailUrl?: string | null;
  durationSec?: number | null;
  sizeBytes?: number | null;
  mimeType?: string | null;
  filename?: string;
  videoId?: string;
  embedUrl?: string;
  youtubeApiConfigured?: boolean;
  metadataNote?: string;
}

interface UploadInitPayload {
  uploadMode?: 'supabase-signed' | 'chunked';
  uploadId?: string;
  projectId?: string;
  storageKey?: string;
  signedUrl?: string;
  token?: string;
  bucket?: string;
  mimeType?: string;
  originalFilename?: string;
  error?: string;
}

interface ImportStatusPayload {
  importId: string;
  projectId: string;
  title: string;
  status: 'validating' | 'downloading' | 'probing' | 'uploading' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  step: string;
  downloadedBytes: number;
  totalBytes: number | null;
  durationSec: number | null;
  errorMessage: string | null;
}

async function extractApiError(
  res: Response,
  fallback: string,
  endpoint: string,
): Promise<{ message: string; payload: Record<string, unknown> }> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text().catch(() => '');
  if (contentType.includes('application/json') && rawText) {
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const msg =
        typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error.trim() : '';
      return {
        message: msg || `${fallback} (HTTP ${res.status}).`,
        payload: parsed,
      };
    } catch {
      // fall through to status-based diagnostic
    }
  }
  if (res.status === 404) {
    return {
      message: `Backend endpoint ${endpoint} was not found (HTTP 404). Make sure the Cutframe API is deployed with the site.`,
      payload: {},
    };
  }
  if (res.status === 413) {
    return {
      message: `Request payload was rejected as too large (HTTP 413). Use direct Supabase Storage upload or check bucket size limits.`,
      payload: {},
    };
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return {
      message: `The backend service was unavailable or timed out (HTTP ${res.status}) while calling ${endpoint}. Please retry.`,
      payload: {},
    };
  }
  const snippet = rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
  return {
    message: snippet
      ? `${fallback} (HTTP ${res.status}): ${snippet}`
      : `${fallback} (HTTP ${res.status}).`,
    payload: {},
  };
}

function uploadFileToSignedSupabaseUrl(
  signedUrl: string,
  file: File,
  contentType: string,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', signedUrl, true);
    xhr.setRequestHeader('Content-Type', contentType || 'video/mp4');
    xhr.setRequestHeader('x-upsert', 'true');

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(92, Math.round((event.loaded / event.total) * 92)));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      let detail = '';
      try {
        const parsed = JSON.parse(xhr.responseText || '{}') as {
          message?: string;
          error?: string;
        };
        detail = parsed.message || parsed.error || '';
      } catch {
        detail = (xhr.responseText || '').slice(0, 180);
      }
      if (xhr.status === 413 || /maximum allowed size|entity too large/i.test(detail)) {
        reject(
          new Error(
            'This video exceeds your Supabase Storage bucket file size limit. Raise the limit in Supabase Dashboard → Storage → videos → Settings.',
          ),
        );
        return;
      }
      reject(
        new Error(
          detail
            ? `Supabase Storage rejected the upload (HTTP ${xhr.status}): ${detail}`
            : `Direct upload to Supabase Storage failed (HTTP ${xhr.status}).`,
        ),
      );
    };

    xhr.onerror = () => {
      reject(
        new Error(
          'Network error while uploading directly to Supabase Storage. Check your connection and Supabase bucket CORS settings.',
        ),
      );
    };

    xhr.onabort = () => {
      reject(new Error('Upload was cancelled.'));
    };

    xhr.send(file);
  });
}

interface UploadModalProps {
  open: boolean;
  initialTab?: UploadModalTab;
  initialUrl?: string;
  maxUploadMb: number;
  storageConfigured?: boolean;
  missingStorageVars?: string[];
  onClose: () => void;
  onUploaded: (projectId: string, autoProcess: boolean) => void;
}

export function UploadModal({
  open,
  initialTab = 'upload',
  initialUrl = '',
  maxUploadMb,
  storageConfigured = true,
  missingStorageVars = [],
  onClose,
  onUploaded,
}: UploadModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pollRef = useRef<number | null>(null);
  const autoInspectedRef = useRef<string>('');

  const [activeTab, setActiveTab] = useState<UploadModalTab>(initialTab);

  // Local file upload state
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [autoProcess, setAutoProcess] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState<string | null>(null);

  // URL import state
  const [urlInput, setUrlInput] = useState(initialUrl);
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<UrlInspectResult | null>(null);
  const [showYoutubeEmbed, setShowYoutubeEmbed] = useState(false);
  const [urlTitle, setUrlTitle] = useState('');
  const [authorizedChecked, setAuthorizedChecked] = useState(false);
  const [importing, setImporting] = useState(false);
  const [activeImportId, setActiveImportId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState(0);
  const [importStep, setImportStep] = useState('');
  const [importBytes, setImportBytes] = useState<{ done: number; total: number | null }>({
    done: 0,
    total: null,
  });
  const [urlError, setUrlError] = useState<string | null>(null);
  const videoMetaRef = useRef<{ durationSec?: number; width?: number; height?: number }>({});

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      if (initialUrl && initialUrl.trim()) {
        setUrlInput(initialUrl.trim());
      }
    } else {
      autoInspectedRef.current = '';
    }
  }, [open, initialTab, initialUrl]);

  useEffect(() => {
    if (!open) {
      stopPolling();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setFile(null);
      setPreviewUrl(null);
      setTitle('');
      setProgress(0);
      setStatusText('');
      setError(null);
      setUploading(false);

      setUrlInput('');
      setInspecting(false);
      setInspectResult(null);
      setShowYoutubeEmbed(false);
      setUrlTitle('');
      setAuthorizedChecked(false);
      setImporting(false);
      setActiveImportId(null);
      setImportProgress(0);
      setImportStep('');
      setImportBytes({ done: 0, total: null });
      setUrlError(null);
      videoMetaRef.current = {};
    }
    return () => stopPolling();
  }, [open, stopPolling]);

  const busy = uploading || importing;

  const acceptFile = (candidate: File) => {
    setError(null);
    const lower = candidate.name.toLowerCase();
    const validExt = ALLOWED_EXTS.some((ext) => lower.endsWith(ext));
    if (!validExt) {
      setError('Unsupported format. Please select an MP4, MOV, WebM, MKV, or M4V video.');
      return;
    }
    if (candidate.size > maxUploadMb * 1024 * 1024) {
      setError(`This file exceeds your current plan upload limit of ${maxUploadMb} MB.`);
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    videoMetaRef.current = {};
    setFile(candidate);
    setPreviewUrl(URL.createObjectURL(candidate));
    const baseName = candidate.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
    setTitle(baseName.slice(0, 100) || 'Untitled Video');
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) acceptFile(dropped);
  };

  const startUpload = async () => {
    if (!file || uploading) return;
    setUploading(true);
    setError(null);
    setProgress(2);
    setStatusText('Creating project and verifying Supabase Storage...');

    try {
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const initRes = await authFetch('/api/upload/init', {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name,
          mimeType: file.type || '',
          totalSize: file.size,
          totalChunks,
          title: title.trim() || file.name,
        }),
      });

      if (!initRes.ok) {
        const errInfo = await extractApiError(
          initRes,
          'Could not initialize upload session',
          '/api/upload/init',
        );
        throw new Error(errInfo.message);
      }

      const initData = (await initRes.json()) as UploadInitPayload;
      if (!initData.projectId) {
        throw new Error('Server did not return a project ID for this upload.');
      }

      if (initData.uploadMode === 'supabase-signed' && initData.signedUrl && initData.storageKey) {
        setStatusText('Uploading directly to private Supabase Storage...');
        await uploadFileToSignedSupabaseUrl(
          initData.signedUrl,
          file,
          initData.mimeType || file.type || 'video/mp4',
          (pct) => {
            setProgress(Math.max(4, pct));
            setStatusText(`Uploading to Supabase Storage...`);
          },
        );

        setProgress(95);
        setStatusText('Verifying stored video and saving metadata...');
        const completeRes = await authFetch('/api/upload/complete', {
          method: 'POST',
          body: JSON.stringify({
            uploadMode: 'supabase-signed',
            projectId: initData.projectId,
            storageKey: initData.storageKey,
            originalFilename: initData.originalFilename || file.name,
            mimeType: initData.mimeType || file.type || 'video/mp4',
            sizeBytes: file.size,
            durationSec: videoMetaRef.current.durationSec,
            width: videoMetaRef.current.width,
            height: videoMetaRef.current.height,
          }),
        });
        if (!completeRes.ok) {
          const errInfo = await extractApiError(
            completeRes,
            'Could not verify uploaded video',
            '/api/upload/complete',
          );
          throw new Error(errInfo.message);
        }
        const completeData = (await completeRes.json()) as { projectId?: string };
        if (!completeData.projectId) {
          throw new Error('Server did not confirm the saved video record.');
        }

        setProgress(100);
        setStatusText('Upload complete.');
        onUploaded(completeData.projectId, autoProcess);
        onClose();
        return;
      }

      // Fallback chunked mode (used only on persistent Node hosts when requested)
      if (!initData.uploadId) {
        throw new Error('Server did not return a valid signed upload URL or upload session.');
      }

      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_SIZE;
        const end = Math.min(file.size, start + CHUNK_SIZE);
        const blob = file.slice(start, end);

        const form = new FormData();
        form.append('uploadId', initData.uploadId);
        form.append('chunkIndex', String(i));
        form.append('chunk', blob, `chunk-${i}`);

        setStatusText(`Uploading chunk ${i + 1} of ${totalChunks}...`);
        const chunkRes = await authFetch('/api/upload/chunk', {
          method: 'POST',
          body: form,
        });
        if (!chunkRes.ok) {
          const errInfo = await extractApiError(
            chunkRes,
            `Failed while uploading chunk ${i + 1}`,
            '/api/upload/chunk',
          );
          throw new Error(errInfo.message);
        }
        setProgress(Math.round(((i + 1) / totalChunks) * 90));
      }

      setStatusText('Validating video streams...');
      const completeRes = await authFetch('/api/upload/complete', {
        method: 'POST',
        body: JSON.stringify({ uploadId: initData.uploadId }),
      });
      if (!completeRes.ok) {
        const errInfo = await extractApiError(
          completeRes,
          'Video validation failed',
          '/api/upload/complete',
        );
        throw new Error(errInfo.message);
      }
      const completeData = (await completeRes.json()) as { projectId?: string };
      if (!completeData.projectId) {
        throw new Error('Video validation did not return a project ID.');
      }

      setProgress(100);
      setStatusText('Upload complete.');
      onUploaded(completeData.projectId, autoProcess);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
      setUploading(false);
    }
  };

  const runInspect = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || importing) return;
      setUrlError(null);
      setInspectResult(null);
      setShowYoutubeEmbed(false);
      setAuthorizedChecked(false);
      setInspecting(true);

      try {
        const res = await authFetch('/api/import/inspect', {
          method: 'POST',
          body: JSON.stringify({ url: trimmed }),
        });
        if (!res.ok) {
          const errInfo = await extractApiError(
            res,
            'Could not validate this video URL',
            '/api/import/inspect',
          );
          throw new Error(errInfo.message);
        }
        const data = (await res.json()) as UrlInspectResult;
        setInspectResult(data);
        setUrlTitle(data.title || 'Imported Video');
      } catch (err) {
        setUrlError(err instanceof Error ? err.message : 'URL validation failed.');
      } finally {
        setInspecting(false);
      }
    },
    [importing],
  );

  const handleInspectUrl = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    await runInspect(urlInput);
  };

  useEffect(() => {
    const trimmed = initialUrl?.trim() ?? '';
    if (open && activeTab === 'url' && trimmed && autoInspectedRef.current !== trimmed) {
      autoInspectedRef.current = trimmed;
      void runInspect(trimmed);
    }
  }, [open, activeTab, initialUrl, runInspect]);

  const handleCancelImport = async () => {
    if (!activeImportId) return;
    stopPolling();
    try {
      await authFetch(`/api/import/cancel/${encodeURIComponent(activeImportId)}`, {
        method: 'POST',
      });
    } catch {
      // ignore cancel network error
    }
    setImporting(false);
    setActiveImportId(null);
    setImportProgress(0);
    setImportStep('');
    setUrlError('Import cancelled.');
  };

  const startUrlImport = async () => {
    if (!inspectResult?.canImport || !authorizedChecked || importing) return;
    setUrlError(null);
    setImporting(true);
    setImportProgress(5);
    setImportStep('Starting authorized video import...');
    setImportBytes({ done: 0, total: inspectResult.sizeBytes ?? null });

    try {
      const res = await authFetch('/api/import/start', {
        method: 'POST',
        body: JSON.stringify({
          url: inspectResult.normalizedUrl,
          title: urlTitle.trim() || inspectResult.title,
          authorized: true,
        }),
      });
      if (!res.ok) {
        const errInfo = await extractApiError(
          res,
          'Could not start video import',
          '/api/import/start',
        );
        throw new Error(errInfo.message);
      }
      const startData = (await res.json()) as ImportStatusPayload;

      // Serverless deployments complete authorized direct imports within the same request (HTTP 201).
      if (startData.status === 'completed' && startData.projectId) {
        setImportProgress(100);
        setImportStep('Import complete.');
        setImportBytes({
          done: startData.downloadedBytes,
          total: startData.totalBytes ?? startData.downloadedBytes,
        });
        setImporting(false);
        setActiveImportId(null);
        onUploaded(startData.projectId, autoProcess);
        onClose();
        return;
      }

      if (!startData.importId) {
        throw new Error('Server did not return an import job ID.');
      }

      const importId = startData.importId;
      setActiveImportId(importId);
      setImportProgress(startData.progress ?? 5);
      setImportStep(startData.step || 'Validating link...');

      stopPolling();
      pollRef.current = window.setInterval(async () => {
        try {
          const statusRes = await authFetch(`/api/import/status/${encodeURIComponent(importId)}`);
          if (!statusRes.ok) return;
          const st = (await statusRes.json()) as ImportStatusPayload;
          setImportProgress(st.progress);
          setImportStep(st.step);
          setImportBytes({ done: st.downloadedBytes, total: st.totalBytes });

          if (st.status === 'completed') {
            stopPolling();
            setImporting(false);
            setActiveImportId(null);
            onUploaded(st.projectId, autoProcess);
            onClose();
          } else if (st.status === 'failed' || st.status === 'cancelled') {
            stopPolling();
            setImporting(false);
            setActiveImportId(null);
            setUrlError(st.errorMessage || 'Video import failed.');
          }
        } catch {
          // transient poll failure; retry next tick
        }
      }, 650);
    } catch (err) {
      stopPolling();
      setImporting(false);
      setActiveImportId(null);
      setUrlError(err instanceof Error ? err.message : 'Could not import video from URL.');
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => !busy && onClose()}
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel w-full max-w-xl rounded-[20px] p-6 max-h-[92vh] overflow-y-auto studio-scroll"
          >
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                  Add source video
                </h2>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Upload a local file or paste an authorized public video link · Up to {maxUploadMb} MB
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                aria-label="Close upload dialog"
                className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Dual Input Mode Tabs */}
            <div
              role="tablist"
              aria-label="Video input method"
              className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900 p-1"
            >
              <button
                type="button"
                role="tab"
                disabled={busy}
                aria-selected={activeTab === 'upload'}
                onClick={() => {
                  setActiveTab('upload');
                  setUrlError(null);
                }}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap disabled:opacity-60 ${
                  activeTab === 'upload'
                    ? 'bg-white dark:bg-[#1c1c21] text-zinc-900 dark:text-zinc-50 shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Video
              </button>
              <button
                type="button"
                role="tab"
                disabled={busy}
                aria-selected={activeTab === 'url'}
                onClick={() => {
                  setActiveTab('url');
                  setError(null);
                }}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap disabled:opacity-60 ${
                  activeTab === 'url'
                    ? 'bg-white dark:bg-[#1c1c21] text-zinc-900 dark:text-zinc-50 shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                Paste Video Link
              </button>
            </div>

            {!storageConfigured && (
              <div className="mb-4 rounded-lg border border-amber-300/70 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                Supabase Storage is not configured yet. Add{' '}
                <span className="font-mono">
                  {(missingStorageVars.length
                    ? missingStorageVars
                    : ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_BUCKET']
                  ).join(', ')}
                </span>{' '}
                in your server environment variables before uploading or importing videos.
              </div>
            )}

            {activeTab === 'upload' ? (
              <>
                {!file ? (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={handleDrop}
                    onClick={() => inputRef.current?.click()}
                    className={`cursor-pointer rounded-xl border border-dashed p-10 text-center transition-colors ${
                      dragging
                        ? 'border-[#D9480F] bg-[#D9480F]/5'
                        : 'border-zinc-300 dark:border-zinc-700 hover:border-zinc-400 dark:hover:border-zinc-500 bg-zinc-50 dark:bg-zinc-900/40'
                    }`}
                  >
                    <Upload className="mx-auto h-7 w-7 text-zinc-400" />
                    <p className="mt-3 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      Drag and drop a video file, or browse
                    </p>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      MP4, MOV, WebM, MKV, or M4V · Direct encrypted upload to Supabase Storage
                    </p>
                    <input
                      ref={inputRef}
                      type="file"
                      accept=".mp4,.mov,.webm,.mkv,.m4v,video/*"
                      className="hidden"
                      onChange={(e) => {
                        const selected = e.target.files?.[0];
                        if (selected) acceptFile(selected);
                      }}
                    />
                  </div>
                ) : (
                  <div className="space-y-4">
                    {previewUrl && (
                      <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800 bg-black">
                        <video
                          src={previewUrl}
                          controls
                          onLoadedMetadata={(e) => {
                            const vid = e.currentTarget;
                            videoMetaRef.current = {
                              durationSec:
                                Number.isFinite(vid.duration) && vid.duration > 0
                                  ? Math.round(vid.duration * 100) / 100
                                  : undefined,
                              width: vid.videoWidth > 0 ? vid.videoWidth : undefined,
                              height: vid.videoHeight > 0 ? vid.videoHeight : undefined,
                            };
                          }}
                          className="max-h-56 w-full object-contain"
                        />
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-3 text-xs text-zinc-600 dark:text-zinc-400">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileVideo className="h-4 w-4 shrink-0 text-zinc-500" />
                        <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                          {file.name}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums shrink-0">
                          {formatBytes(file.size)}
                        </span>
                      </div>
                      {!uploading && (
                        <button
                          type="button"
                          onClick={() => {
                            if (previewUrl) URL.revokeObjectURL(previewUrl);
                            setFile(null);
                            setPreviewUrl(null);
                          }}
                          className="text-xs underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100 shrink-0"
                        >
                          Change
                        </button>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                        Project title
                      </label>
                      <input
                        type="text"
                        value={title}
                        disabled={uploading}
                        onChange={(e) => setTitle(e.target.value)}
                        maxLength={120}
                        className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2 text-sm text-zinc-900 dark:text-zinc-100 disabled:opacity-60"
                      />
                    </div>

                    <label className="flex items-center gap-2.5 text-sm text-zinc-700 dark:text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoProcess}
                        disabled={uploading}
                        onChange={(e) => setAutoProcess(e.target.checked)}
                        className="h-4 w-4 accent-[#D9480F]"
                      />
                      <span>Start AI transcription and clipping right after upload</span>
                    </label>

                    {uploading && (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center justify-between text-xs text-zinc-600 dark:text-zinc-400">
                          <span className="inline-flex items-center gap-1.5">
                            {progress === 100 ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D9480F]" />
                            )}
                            {statusText}
                          </span>
                          <span className="font-mono tabular-nums">{progress}%</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                          <div
                            className="h-full bg-[#D9480F] transition-all duration-200"
                            style={{ width: `${progress}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {error && (
                  <p className="mt-4 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {error}
                  </p>
                )}

                <div className="mt-6 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={onClose}
                    className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!file || uploading || !storageConfigured}
                    onClick={startUpload}
                    className="btn-orange-gradient inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50 whitespace-nowrap"
                  >
                    {uploading && <Loader2 className="h-4 w-4 animate-spin" />}
                    {uploading ? 'Uploading...' : 'Upload Video'}
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-4">
                <form onSubmit={handleInspectUrl} className="space-y-2">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Public video URL
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Globe className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
                      <input
                        type="text"
                        inputMode="url"
                        value={urlInput}
                        disabled={inspecting || importing}
                        onChange={(e) => {
                          setUrlInput(e.target.value);
                          if (inspectResult) setInspectResult(null);
                          if (showYoutubeEmbed) setShowYoutubeEmbed(false);
                          if (urlError) setUrlError(null);
                        }}
                        placeholder="https://example.com/my-video.mp4 or youtu.be/..."
                        className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 pl-9 pr-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 disabled:opacity-60"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={!urlInput.trim() || inspecting || importing}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 px-4 py-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100 disabled:opacity-50 whitespace-nowrap"
                    >
                      {inspecting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {inspecting ? 'Checking...' : 'Check Link'}
                    </button>
                  </div>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Supports direct authorized public MP4, MOV, WebM, MKV, and M4V links. YouTube
                    links show real metadata previews without bypassing platform download rules.
                  </p>
                </form>

                {inspectResult && (
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-4 space-y-3">
                    <div className="flex gap-3 items-start">
                      {inspectResult.thumbnailUrl ? (
                        <img
                          src={inspectResult.thumbnailUrl}
                          alt={inspectResult.title}
                          referrerPolicy="no-referrer"
                          className="h-16 w-28 shrink-0 rounded-lg object-cover border border-zinc-200 dark:border-zinc-700 bg-zinc-900"
                        />
                      ) : (
                        <div className="h-16 w-24 shrink-0 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-200/70 dark:bg-zinc-800 flex items-center justify-center">
                          <FileVideo className="h-6 w-6 text-zinc-500" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          <span>{inspectResult.providerLabel}</span>
                          {inspectResult.canImport && (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" />
                              Ready to import
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100 line-clamp-2">
                          {inspectResult.title}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {inspectResult.author && <span>{inspectResult.author}</span>}
                          {inspectResult.durationSec ? (
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                              <Clock className="h-3 w-3" />
                              {formatDuration(inspectResult.durationSec)}
                            </span>
                          ) : null}
                          {inspectResult.sizeBytes ? (
                            <span className="font-mono tabular-nums">
                              {formatBytes(inspectResult.sizeBytes)}
                            </span>
                          ) : null}
                          {inspectResult.mimeType && (
                            <span className="font-mono">{inspectResult.mimeType}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {inspectResult.canImport ? (
                      <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                        <div>
                          <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                            Project title
                          </label>
                          <input
                            type="text"
                            value={urlTitle}
                            disabled={importing}
                            onChange={(e) => setUrlTitle(e.target.value)}
                            maxLength={120}
                            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 disabled:opacity-60"
                          />
                        </div>

                        <label className="flex items-start gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={authorizedChecked}
                            disabled={importing}
                            onChange={(e) => setAuthorizedChecked(e.target.checked)}
                            className="mt-0.5 h-4 w-4 accent-[#D9480F]"
                          />
                          <span>
                            I own this video or have explicit permission to import and clip it.
                          </span>
                        </label>

                        <label className="flex items-center gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={autoProcess}
                            disabled={importing}
                            onChange={(e) => setAutoProcess(e.target.checked)}
                            className="h-4 w-4 accent-[#D9480F]"
                          />
                          <span>Start AI transcription and clipping right after import</span>
                        </label>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-amber-300/60 dark:border-amber-800/60 bg-amber-50/90 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-2.5">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                          <div className="space-y-1.5 leading-relaxed">
                            <p>{inspectResult.reason}</p>
                            {inspectResult.sourceType === 'youtube' && inspectResult.metadataNote && (
                              <p className="text-[11px] opacity-90">{inspectResult.metadataNote}</p>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 pl-6">
                          <button
                            type="button"
                            onClick={() => setActiveTab('upload')}
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#D9480F] hover:bg-[#C2410C] px-3 py-1.5 text-[11px] font-semibold text-white whitespace-nowrap"
                          >
                            <Upload className="h-3 w-3" />
                            Upload Video File Instead
                          </button>
                          {inspectResult.sourceType === 'youtube' && inspectResult.embedUrl && (
                            <button
                              type="button"
                              onClick={() => setShowYoutubeEmbed((prev) => !prev)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium underline underline-offset-2"
                            >
                              <Play className="h-3 w-3" />
                              {showYoutubeEmbed ? 'Hide Preview' : 'Watch Preview'}
                            </button>
                          )}
                          {inspectResult.sourceType === 'youtube' && (
                            <a
                              href={inspectResult.normalizedUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-medium underline underline-offset-2"
                            >
                              Open on YouTube
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        {inspectResult.sourceType === 'youtube' &&
                          inspectResult.embedUrl &&
                          showYoutubeEmbed && (
                            <div className="mt-2 overflow-hidden rounded-lg border border-amber-400/40 bg-black aspect-video">
                              <iframe
                                src={inspectResult.embedUrl}
                                title={inspectResult.title}
                                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                allowFullScreen
                                className="h-full w-full"
                              />
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                )}

                {importing && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-xs text-zinc-600 dark:text-zinc-400">
                      <span className="inline-flex items-center gap-1.5">
                        {importProgress === 100 ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D9480F]" />
                        )}
                        {importStep}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatBytes(importBytes.done)}
                        {importBytes.total ? ` / ${formatBytes(importBytes.total)}` : ''} ·{' '}
                        {importProgress}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                      <div
                        className="h-full bg-[#D9480F] transition-all duration-200"
                        style={{ width: `${importProgress}%` }}
                      />
                    </div>
                  </div>
                )}

                {urlError && (
                  <p className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {urlError}
                  </p>
                )}

                <div className="mt-6 flex items-center justify-end gap-3">
                  {importing ? (
                    <button
                      type="button"
                      onClick={handleCancelImport}
                      className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 whitespace-nowrap"
                    >
                      Cancel Import
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 whitespace-nowrap"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={
                      !inspectResult?.canImport ||
                      !authorizedChecked ||
                      importing ||
                      !storageConfigured
                    }
                    onClick={startUrlImport}
                    className="btn-orange-gradient inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50 whitespace-nowrap"
                  >
                    {importing && <Loader2 className="h-4 w-4 animate-spin" />}
                    {importing ? 'Importing...' : 'Import Video'}
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
