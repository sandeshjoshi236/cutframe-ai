import {
  ArrowLeft,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../lib/firebase.ts';
import {
  formatBytes,
  formatDuration,
  formatStatusLabel,
  formatTimecode,
  getStatusTextColor,
} from '../lib/utils.ts';
import type { ClipItem, ProjectDetail as ProjectDetailType } from '../types/index.ts';

interface ProjectDetailProps {
  projectId: string;
  autoStartProcessing?: boolean;
  onBack: () => void;
  onEditClip: (clip: ClipItem, project: ProjectDetailType) => void;
  onDeleted: () => void;
  onAccountChanged: () => void;
}

export function ProjectDetail({
  projectId,
  autoStartProcessing = false,
  onBack,
  onEditClip,
  onDeleted,
  onAccountChanged,
}: ProjectDetailProps) {
  const [project, setProject] = useState<ProjectDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [tab, setTab] = useState<'clips' | 'transcript' | 'source'>('clips');
  const [expandedScoreClipId, setExpandedScoreClipId] = useState<string | null>(null);
  const [autoTriggered, setAutoTriggered] = useState(false);

  const loadProject = useCallback(async () => {
    try {
      const res = await authFetch(`/api/projects/${projectId}`);
      const data = (await res.json().catch(() => ({}))) as {
        project?: ProjectDetailType;
        error?: string;
      };
      if (!res.ok || !data.project) {
        throw new Error(data.error || 'Could not load project.');
      }
      setProject(data.project);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load project.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    loadProject();
  }, [loadProject]);

  const handleStartProcessing = useCallback(async () => {
    setStarting(true);
    setError(null);
    try {
      const res = await authFetch(`/api/projects/${projectId}/process`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not start AI processing.');
      }
      await loadProject();
      onAccountChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Processing failed to start.');
    } finally {
      setStarting(false);
    }
  }, [projectId, loadProject, onAccountChanged]);

  useEffect(() => {
    if (
      autoStartProcessing &&
      !autoTriggered &&
      project &&
      project.video &&
      project.status === 'draft' &&
      !project.latestJob
    ) {
      setAutoTriggered(true);
      handleStartProcessing();
    }
  }, [autoStartProcessing, autoTriggered, project, handleStartProcessing]);

  // Poll live status while job is active
  useEffect(() => {
    const activeStatuses = ['queued', 'processing', 'extracting_audio', 'transcribing', 'analyzing', 'clipping'];
    const isActive =
      project &&
      (activeStatuses.includes(project.status) ||
        (project.latestJob && activeStatuses.includes(project.latestJob.status)));
    if (!isActive) return;

    const timer = window.setInterval(() => {
      loadProject();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [project, loadProject]);

  // Refresh credits when job finishes
  useEffect(() => {
    if (project?.latestJob?.status === 'completed') {
      onAccountChanged();
    }
  }, [project?.latestJob?.status, onAccountChanged]);

  const handleDelete = async () => {
    if (!window.confirm('Delete this project and all generated clips? This cannot be undone.')) {
      return;
    }
    setDeleting(true);
    try {
      const res = await authFetch(`/api/projects/${projectId}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Delete failed.');
      }
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete project.');
      setDeleting(false);
    }
  };

  const handleDownloadAll = async () => {
    try {
      const res = await authFetch(`/api/projects/${projectId}/download-all`);
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'ZIP export failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project?.title || 'clips'}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download clips ZIP.');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-sm text-zinc-500 gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading project...
      </div>
    );
  }

  if (!project) {
    return (
      <div className="py-12">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          <ArrowLeft className="h-4 w-4" /> Back to projects
        </button>
        <p className="mt-6 text-sm text-rose-600">{error || 'Project not found.'}</p>
      </div>
    );
  }

  const job = project.latestJob;
  const isJobRunning =
    project.status === 'queued' ||
    project.status === 'processing' ||
    (job &&
      ['queued', 'extracting_audio', 'transcribing', 'analyzing', 'clipping'].includes(job.status));

  const estimatedCredits = project.video
    ? Math.max(1, Math.ceil(project.video.durationSec / 60)) * 5
    : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-5">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 mb-3"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All projects
          </button>
          <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 truncate">
            {project.title}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
            <span className={`font-medium ${getStatusTextColor(project.status)}`}>
              {formatStatusLabel(project.status)}
            </span>
            {project.video && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {formatDuration(project.video.durationSec)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {project.video.width}×{project.video.height}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {formatBytes(project.video.sizeBytes)}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{project.clips.length} clip(s)</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {project.clips.length > 0 && (
            <button
              type="button"
              onClick={handleDownloadAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#141417] px-3.5 py-2 text-xs font-medium text-zinc-900 dark:text-zinc-100 hover:bg-zinc-50 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Download All (ZIP)
            </button>
          )}
          <button
            type="button"
            disabled={starting || isJobRunning || !project.video}
            onClick={handleStartProcessing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D9480F] hover:bg-[#C2410C] dark:bg-[#EA580C] dark:hover:bg-[#D9480F] px-4 py-2 text-xs font-medium text-white transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {starting || isJobRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : project.clips.length > 0 ? (
              <RefreshCw className="h-3.5 w-3.5" />
            ) : (
              <Scissors className="h-3.5 w-3.5" />
            )}
            {project.clips.length > 0
              ? `Re-run AI (${estimatedCredits} cr)`
              : `Generate Clips (${estimatedCredits} cr)`}
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={handleDelete}
            aria-label="Delete project"
            className="rounded-lg border border-zinc-300 dark:border-zinc-700 p-2 text-zinc-500 hover:text-rose-600 hover:border-rose-300 dark:hover:border-rose-800 transition-colors"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Honest real-time job progress */}
      {job && (isJobRunning || job.status === 'failed') && (
        <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] p-5 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              {isJobRunning && <Loader2 className="h-4 w-4 animate-spin text-[#D9480F]" />}
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {job.currentStep}
              </h2>
            </div>
            <span className="font-mono text-xs tabular-nums text-zinc-500">{job.progress}%</span>
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div
              className={`h-full transition-all duration-300 ${
                job.status === 'failed' ? 'bg-rose-600' : 'bg-[#D9480F]'
              }`}
              style={{ width: `${job.status === 'failed' ? 100 : job.progress}%` }}
            />
          </div>

          {job.errorMessage && (
            <p className="text-xs text-rose-700 dark:text-rose-300">{job.errorMessage}</p>
          )}

          {job.logMessages && job.logMessages.length > 0 && (
            <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800/80 space-y-1 max-h-28 overflow-y-auto studio-scroll">
              {job.logMessages.slice(-5).map((entry, idx) => (
                <p key={idx} className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                  {new Date(entry.time).toLocaleTimeString()} · {entry.message}
                </p>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Segmented View Tabs */}
      <div className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 p-1">
        {(
          [
            { id: 'clips', label: `Clips (${project.clips.length})` },
            { id: 'transcript', label: 'Transcript' },
            { id: 'source', label: 'Source Video' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === item.id
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {tab === 'clips' && (
        <div>
          {project.clips.length === 0 ? (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] p-12 text-center">
              <Scissors className="mx-auto h-7 w-7 text-zinc-400" />
              <h3 className="mt-3 font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                {isJobRunning ? 'Generating your clips...' : 'No clips generated yet'}
              </h3>
              <p className="mx-auto mt-1 max-w-md text-sm text-zinc-600 dark:text-zinc-400">
                {isJobRunning
                  ? 'FFmpeg and AI analysis are running in the background. Finished clips will appear here automatically.'
                  : `Click Generate Clips above to transcribe audio, identify engaging highlights, and render reframed vertical shorts (${estimatedCredits} credits).`}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {project.clips.map((clip) => {
                const expanded = expandedScoreClipId === clip.id;
                return (
                  <article
                    key={clip.id}
                    className="flex flex-col rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] overflow-hidden"
                  >
                    <div
                      onClick={() => onEditClip(clip, project)}
                      className="relative aspect-[9/16] max-h-[340px] w-full cursor-pointer bg-zinc-950 overflow-hidden group"
                    >
                      {clip.thumbnailUrl ? (
                        <img
                          src={clip.thumbnailUrl}
                          alt={clip.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-zinc-500 text-xs">
                          Preview ready in editor
                        </div>
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/90 text-zinc-900 shadow-lg">
                          <Play className="h-5 w-5 fill-current ml-0.5" />
                        </span>
                      </div>
                      <div className="absolute bottom-3 inset-x-4 flex items-end justify-between gap-2 text-white">
                        <span className="font-mono text-xs tabular-nums">
                          {formatTimecode(clip.startTime)} – {formatTimecode(clip.endTime)}
                        </span>
                        <span className="font-mono text-xs font-semibold tabular-nums">
                          Score {clip.viralScore}/100
                        </span>
                      </div>
                    </div>

                    <div className="p-4 flex flex-col flex-1 justify-between gap-3">
                      <div>
                        <h3 className="font-display text-base font-semibold leading-snug text-zinc-900 dark:text-zinc-100">
                          {clip.title}
                        </h3>
                        <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400 line-clamp-2">
                          {clip.hookText || clip.reasoning}
                        </p>

                        <div className="mt-2.5 flex items-center justify-between text-xs text-zinc-500">
                          <span className="font-mono tabular-nums">
                            {Math.round(clip.durationSec)}s · {clip.aspectRatio} ·{' '}
                            {clip.exportResolution.toUpperCase()}
                          </span>
                          <button
                            type="button"
                            onClick={() => setExpandedScoreClipId(expanded ? null : clip.id)}
                            className="underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-200"
                          >
                            {expanded ? 'Hide score' : 'Score details'}
                          </button>
                        </div>

                        {expanded && (
                          <div className="mt-3 rounded-lg bg-zinc-50 dark:bg-zinc-900/70 p-3 space-y-1.5 text-xs">
                            {(
                              [
                                ['Opening hook', clip.scoreBreakdown.hookStrength],
                                ['Content clarity', clip.scoreBreakdown.contentClarity],
                                ['Emotional engagement', clip.scoreBreakdown.emotionalEngagement],
                                ['Standalone context', clip.scoreBreakdown.standaloneContext],
                                ['Pacing & interest', clip.scoreBreakdown.pacingInterest],
                                ['Duration fit', clip.scoreBreakdown.durationFit],
                              ] as Array<[string, number]>
                            ).map(([label, val]) => (
                              <div key={label} className="flex items-center justify-between gap-3">
                                <span className="text-zinc-600 dark:text-zinc-400">{label}</span>
                                <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                  {val}/100
                                </span>
                              </div>
                            ))}
                            <p className="pt-1.5 border-t border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-500">
                              Editorial estimate only. Does not guarantee platform virality.
                            </p>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800/80">
                        <button
                          type="button"
                          onClick={() => onEditClip(clip, project)}
                          className="flex-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-800 dark:hover:bg-zinc-200 px-3 py-2 text-xs font-medium text-white dark:text-zinc-900 transition-colors whitespace-nowrap"
                        >
                          Edit & Export
                        </button>
                        {clip.exportUrl && (
                          <a
                            href={clip.exportUrl}
                            download
                            className="rounded-lg border border-zinc-300 dark:border-zinc-700 p-2 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                            aria-label="Download clip MP4"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'transcript' && (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] p-6">
          {!project.transcript ? (
            <p className="text-sm text-zinc-500">
              No transcript yet. Run AI processing to generate timestamped speech captions.
            </p>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-3 text-xs text-zinc-500">
                <span>
                  Language: <strong className="text-zinc-900 dark:text-zinc-100">{project.transcript.language}</strong>
                </span>
                <span className="font-mono">{project.transcript.segments.length} segments</span>
              </div>
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70 max-h-[520px] overflow-y-auto studio-scroll pr-2">
                {project.transcript.segments.map((seg) => (
                  <div key={seg.id} className="py-3 grid grid-cols-[90px_1fr] gap-4 text-sm">
                    <span className="font-mono text-xs tabular-nums text-zinc-500 pt-0.5">
                      {formatTimecode(seg.start)}
                    </span>
                    <p className="text-zinc-800 dark:text-zinc-200 leading-relaxed">{seg.text}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'source' && (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] p-6">
          {project.video?.streamUrl ? (
            <video
              src={project.video.streamUrl}
              controls
              className="mx-auto max-h-[520px] w-full rounded-lg bg-black"
            />
          ) : (
            <p className="text-sm text-zinc-500">Source video stream is unavailable.</p>
          )}
        </div>
      )}
    </div>
  );
}
