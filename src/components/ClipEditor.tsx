import {
  ArrowLeft,
  Download,
  FileText,
  Loader2,
  Pause,
  Play,
  Save,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { authFetch } from '../lib/firebase.ts';
import { formatTimecode } from '../lib/utils.ts';
import type {
  AspectRatio,
  CaptionPreset,
  CaptionStyle,
  ClipItem,
  ExportResolution,
  ProjectDetail as ProjectDetailType,
  TranscriptSegment,
} from '../types/index.ts';

interface ClipEditorProps {
  clip: ClipItem;
  project: ProjectDetailType;
  maxResolution: ExportResolution;
  onBack: () => void;
  onClipUpdated: (updated: ClipItem) => void;
}

const PRESET_STYLES: Record<CaptionPreset, { label: string; style: Partial<CaptionStyle> }> = {
  kinetic_highlight: {
    label: 'Kinetic Highlight',
    style: {
      fontFamily: 'DM Sans',
      fontSize: 22,
      textColor: '#FFFFFF',
      highlightColor: '#F97316',
      backgroundColor: '#0C0C0E',
      backgroundOpacity: 0.72,
      uppercase: false,
      showBackground: true,
      animated: true,
    },
  },
  bold_impact: {
    label: 'Bold Impact',
    style: {
      fontFamily: 'Bricolage Grotesque',
      fontSize: 26,
      textColor: '#FFFFFF',
      highlightColor: '#FACC15',
      backgroundColor: '#000000',
      backgroundOpacity: 0.0,
      uppercase: true,
      showBackground: false,
      animated: true,
    },
  },
  clean_subtitle: {
    label: 'Clean Subtitle',
    style: {
      fontFamily: 'DM Sans',
      fontSize: 18,
      textColor: '#FFFFFF',
      highlightColor: '#FFFFFF',
      backgroundColor: '#111113',
      backgroundOpacity: 0.82,
      uppercase: false,
      showBackground: true,
      animated: false,
    },
  },
  studio_minimal: {
    label: 'Studio Minimal',
    style: {
      fontFamily: 'DM Sans',
      fontSize: 19,
      textColor: '#F4F4F5',
      highlightColor: '#FB923C',
      backgroundColor: '#000000',
      backgroundOpacity: 0.45,
      uppercase: false,
      showBackground: true,
      animated: true,
    },
  },
};

export function ClipEditor({
  clip: initialClip,
  project,
  maxResolution,
  onBack,
  onClipUpdated,
}: ClipEditorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [title, setTitle] = useState(initialClip.title);
  const [startTime, setStartTime] = useState(initialClip.startTime);
  const [endTime, setEndTime] = useState(initialClip.endTime);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(initialClip.aspectRatio);
  const [cropX, setCropX] = useState(initialClip.cropXPercent);
  const [cropY, setCropY] = useState(initialClip.cropYPercent);
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>(initialClip.captionStyle);
  const [segments, setSegments] = useState<TranscriptSegment[]>(initialClip.transcriptSegment);
  const [resolution, setResolution] = useState<ExportResolution>(initialClip.exportResolution);
  const [burnCaptions, setBurnCaptions] = useState(true);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(initialClip.startTime);
  const [activeTab, setActiveTab] = useState<'captions' | 'style' | 'frame'>('captions');

  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(initialClip.exportUrl ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sourceDuration = project.video?.durationSec ?? Math.max(endTime, 60);
  const videoUrl = project.video?.streamUrl || initialClip.streamUrl;

  useEffect(() => {
    const vid = videoRef.current;
    if (vid && videoUrl) {
      vid.currentTime = startTime;
    }
  }, [videoUrl]);

  const handleTimeUpdate = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.currentTime >= endTime) {
      vid.currentTime = startTime;
      if (!playing) vid.pause();
    }
    setCurrentTime(vid.currentTime);
  };

  const togglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      if (vid.currentTime < startTime || vid.currentTime >= endTime) {
        vid.currentTime = startTime;
      }
      vid.play();
      setPlaying(true);
    } else {
      vid.pause();
      setPlaying(false);
    }
  };

  const seekTo = (t: number) => {
    const clamped = Math.max(0, Math.min(sourceDuration, t));
    setCurrentTime(clamped);
    if (videoRef.current) videoRef.current.currentTime = clamped;
  };

  const activeCaptionText = useMemo(() => {
    const active = segments.find((s) => currentTime >= s.start && currentTime <= s.end);
    if (!active) return '';
    return captionStyle.uppercase ? active.text.toUpperCase() : active.text;
  }, [segments, currentTime, captionStyle.uppercase]);

  const saveChanges = async (): Promise<ClipItem | null> => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/clips/${initialClip.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: title.trim() || initialClip.title,
          startTime,
          endTime,
          aspectRatio,
          cropXPercent: cropX,
          cropYPercent: cropY,
          captionStyle,
          transcriptSegment: segments,
          exportResolution: resolution,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) {
        throw new Error(data.error || 'Could not save clip edits.');
      }
      onClipUpdated(data.clip);
      setNotice('Changes saved.');
      return data.clip;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleExportMp4 = async () => {
    const saved = await saveChanges();
    if (!saved) return;

    setExporting(true);
    setError(null);
    setNotice('Rendering MP4 with FFmpeg and burning captions...');
    try {
      const res = await authFetch(`/api/clips/${initialClip.id}/export`, {
        method: 'POST',
        body: JSON.stringify({
          resolution,
          burnCaptions,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        clip?: ClipItem;
        downloadUrl?: string;
        resolutionUsed?: string;
        resolutionCapped?: boolean;
        error?: string;
      };
      if (!res.ok || !data.downloadUrl) {
        throw new Error(data.error || 'MP4 export failed.');
      }
      setDownloadUrl(data.downloadUrl);
      if (data.clip) onClipUpdated(data.clip);
      setNotice(
        data.resolutionCapped
          ? `Export ready at ${data.resolutionUsed?.toUpperCase()} (plan maximum).`
          : `Export ready at ${data.resolutionUsed?.toUpperCase()}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadSrt = async () => {
    try {
      const res = await authFetch(`/api/clips/${initialClip.id}/srt`);
      if (!res.ok) throw new Error('Could not download SRT file.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${title || 'clip'}.srt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SRT export failed.');
    }
  };

  const hexToRgba = (hex: string, alpha: number) => {
    const clean = hex.replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };

  const frameClass =
    aspectRatio === '9:16'
      ? 'aspect-[9/16] max-h-[500px] mx-auto'
      : aspectRatio === '1:1'
        ? 'aspect-square max-h-[460px] mx-auto'
        : 'aspect-video w-full max-w-[680px] mx-auto';

  const clipWords = activeCaptionText.split(/\s+/).filter(Boolean);

  return (
    <div className="space-y-5">
      {/* Editor Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Project
          </button>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="Clip title"
            className="min-w-0 flex-1 bg-transparent font-display text-lg font-semibold text-zinc-900 dark:text-zinc-50 focus:outline-none border-b border-transparent focus:border-[#D9480F]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadSrt}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 whitespace-nowrap"
          >
            <FileText className="h-3.5 w-3.5" />
            SRT
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={saveChanges}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-900 dark:text-zinc-100 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={handleExportMp4}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D9480F] hover:bg-[#C2410C] dark:bg-[#EA580C] dark:hover:bg-[#D9480F] px-4 py-2 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {exporting ? 'Rendering MP4...' : 'Export MP4'}
          </button>
          {downloadUrl && !exporting && (
            <a
              href={downloadUrl}
              download
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3.5 py-2 text-xs font-medium text-white dark:text-zinc-900 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Download File
            </a>
          )}
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </p>
      )}

      {/* Main Split Editor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Preview Stage + Timeline */}
        <div className="lg:col-span-7 space-y-4">
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-[#0F0F12] p-5">
            <div
              className={`relative overflow-hidden rounded-lg bg-black shadow-lg ${frameClass}`}
              onClick={togglePlay}
            >
              {videoUrl ? (
                <video
                  ref={videoRef}
                  src={videoUrl}
                  playsInline
                  onTimeUpdate={handleTimeUpdate}
                  onPause={() => setPlaying(false)}
                  onPlay={() => setPlaying(true)}
                  className="h-full w-full object-cover"
                  style={{ objectPosition: `${cropX}% ${cropY}%` }}
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                  Source video preview unavailable
                </div>
              )}

              {/* Live Caption Preview */}
              {activeCaptionText && (
                <div
                  className="pointer-events-none absolute inset-x-4 flex justify-center text-center"
                  style={{ top: `${captionStyle.positionY}%`, transform: 'translateY(-50%)' }}
                >
                  <span
                    className="inline-block rounded-md px-3 py-1 font-semibold leading-snug max-w-[92%]"
                    style={{
                      fontFamily: captionStyle.fontFamily,
                      fontSize: `${Math.max(12, Math.round(captionStyle.fontSize * 0.72))}px`,
                      color: captionStyle.textColor,
                      backgroundColor: captionStyle.showBackground
                        ? hexToRgba(captionStyle.backgroundColor, captionStyle.backgroundOpacity)
                        : 'transparent',
                      textShadow: captionStyle.showBackground
                        ? 'none'
                        : '0 2px 6px rgba(0,0,0,0.85)',
                    }}
                  >
                    {clipWords.map((word, idx) => (
                      <span
                        key={`${word}-${idx}`}
                        style={{
                          color:
                            idx === 0 && captionStyle.animated
                              ? captionStyle.highlightColor
                              : captionStyle.textColor,
                        }}
                      >
                        {word}
                        {idx < clipWords.length - 1 ? ' ' : ''}
                      </span>
                    ))}
                  </span>
                </div>
              )}
            </div>

            {/* Playback Bar & Trim Controls */}
            <div className="mt-4 space-y-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={playing ? 'Pause preview' : 'Play preview'}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900"
                >
                  {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
                </button>

                <input
                  type="range"
                  min={0}
                  max={sourceDuration}
                  step={0.1}
                  value={currentTime}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  aria-label="Timeline playhead"
                  className="flex-1 accent-[#D9480F]"
                />

                <span className="font-mono text-xs tabular-nums text-zinc-600 dark:text-zinc-400 shrink-0">
                  {formatTimecode(currentTime)} / {formatTimecode(sourceDuration)}
                </span>
              </div>

              {/* Start/End Trimming */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 border-t border-zinc-200 dark:border-zinc-800 pt-3 text-xs">
                <div>
                  <label className="block text-zinc-500 mb-1">Start (sec)</label>
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, endTime - 0.5)}
                    step={0.1}
                    value={startTime}
                    onChange={(e) => {
                      const val = Math.max(0, Math.min(endTime - 0.5, Number(e.target.value) || 0));
                      setStartTime(Math.round(val * 10) / 10);
                    }}
                    className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 mb-1">End (sec)</label>
                  <input
                    type="number"
                    min={startTime + 0.5}
                    max={sourceDuration}
                    step={0.1}
                    value={endTime}
                    onChange={(e) => {
                      const val = Math.max(
                        startTime + 0.5,
                        Math.min(sourceDuration, Number(e.target.value) || startTime + 1),
                      );
                      setEndTime(Math.round(val * 10) / 10);
                    }}
                    className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 mb-1">Clip length</label>
                  <div className="rounded-md bg-zinc-200/60 dark:bg-zinc-800/70 px-2.5 py-1.5 font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                    {(endTime - startTime).toFixed(1)}s
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Controls Inspector */}
        <div className="lg:col-span-5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141417] overflow-hidden">
          <div className="grid grid-cols-3 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-1 gap-1">
            {(
              [
                ['captions', 'Captions'],
                ['style', 'Style'],
                ['frame', 'Frame & Export'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`rounded-md py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === id
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="p-5 max-h-[540px] overflow-y-auto studio-scroll space-y-4">
            {activeTab === 'captions' && (
              <>
                {segments.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    No caption lines in this range. Add a caption line below.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {segments.map((seg, idx) => (
                      <div
                        key={seg.id}
                        className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-500">
                          <button
                            type="button"
                            onClick={() => seekTo(seg.start)}
                            className="hover:text-[#D9480F]"
                          >
                            {formatTimecode(seg.start)} – {formatTimecode(seg.end)}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSegments((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-zinc-400 hover:text-rose-600"
                          >
                            Remove
                          </button>
                        </div>
                        <textarea
                          rows={2}
                          value={seg.text}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSegments((prev) =>
                              prev.map((s, i) => (i === idx ? { ...s, text: val } : s)),
                            );
                          }}
                          className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 resize-none"
                        />
                      </div>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setSegments((prev) => [
                      ...prev,
                      {
                        id: `seg-${Date.now()}`,
                        start: currentTime,
                        end: Math.min(endTime, currentTime + 2.5),
                        text: 'New caption line',
                      },
                    ])
                  }
                  className="w-full rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:border-zinc-400"
                >
                  Add caption line at playhead
                </button>
              </>
            )}

            {activeTab === 'style' && (
              <div className="space-y-4 text-xs">
                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-300 mb-2">
                    Caption preset
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {(Object.keys(PRESET_STYLES) as CaptionPreset[]).map((key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() =>
                          setCaptionStyle((prev) => ({
                            ...prev,
                            preset: key,
                            ...PRESET_STYLES[key].style,
                          }))
                        }
                        className={`rounded-lg border px-3 py-2 text-left font-medium transition-colors ${
                          captionStyle.preset === key
                            ? 'border-[#D9480F] bg-[#D9480F]/10 text-zinc-900 dark:text-zinc-100'
                            : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400'
                        }`}
                      >
                        {PRESET_STYLES[key].label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-zinc-600 dark:text-zinc-400 mb-1">Font</label>
                    <select
                      value={captionStyle.fontFamily}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, fontFamily: e.target.value }))
                      }
                      className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-2"
                    >
                      <option value="DM Sans">DM Sans</option>
                      <option value="Bricolage Grotesque">Bricolage Grotesque</option>
                      <option value="DejaVu Sans">DejaVu Sans</option>
                      <option value="Arial">Arial</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-zinc-600 dark:text-zinc-400 mb-1">
                      Size ({captionStyle.fontSize}px)
                    </label>
                    <input
                      type="range"
                      min={14}
                      max={36}
                      value={captionStyle.fontSize}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, fontSize: Number(e.target.value) }))
                      }
                      className="w-full accent-[#D9480F] mt-2"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-zinc-600 dark:text-zinc-400 mb-1">Text</label>
                    <input
                      type="color"
                      value={captionStyle.textColor}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, textColor: e.target.value }))
                      }
                      className="h-9 w-full rounded border border-zinc-300 dark:border-zinc-700 bg-transparent cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-zinc-600 dark:text-zinc-400 mb-1">Highlight</label>
                    <input
                      type="color"
                      value={captionStyle.highlightColor}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, highlightColor: e.target.value }))
                      }
                      className="h-9 w-full rounded border border-zinc-300 dark:border-zinc-700 bg-transparent cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-zinc-600 dark:text-zinc-400 mb-1">Backdrop</label>
                    <input
                      type="color"
                      value={captionStyle.backgroundColor}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, backgroundColor: e.target.value }))
                      }
                      className="h-9 w-full rounded border border-zinc-300 dark:border-zinc-700 bg-transparent cursor-pointer"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-zinc-600 dark:text-zinc-400 mb-1">
                    Vertical position ({captionStyle.positionY}%)
                  </label>
                  <input
                    type="range"
                    min={15}
                    max={90}
                    value={captionStyle.positionY}
                    onChange={(e) =>
                      setCaptionStyle((p) => ({ ...p, positionY: Number(e.target.value) }))
                    }
                    className="w-full accent-[#D9480F]"
                  />
                </div>

                <div>
                  <label className="block text-zinc-600 dark:text-zinc-400 mb-1">
                    Backdrop opacity ({Math.round(captionStyle.backgroundOpacity * 100)}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={captionStyle.backgroundOpacity}
                    onChange={(e) =>
                      setCaptionStyle((p) => ({
                        ...p,
                        backgroundOpacity: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#D9480F]"
                  />
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={captionStyle.showBackground}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, showBackground: e.target.checked }))
                      }
                      className="accent-[#D9480F]"
                    />
                    Show caption background box
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={captionStyle.uppercase}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, uppercase: e.target.checked }))
                      }
                      className="accent-[#D9480F]"
                    />
                    Uppercase captions
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={captionStyle.animated}
                      onChange={(e) =>
                        setCaptionStyle((p) => ({ ...p, animated: e.target.checked }))
                      }
                      className="accent-[#D9480F]"
                    />
                    Highlight lead words in preset
                  </label>
                </div>
              </div>
            )}

            {activeTab === 'frame' && (
              <div className="space-y-5 text-xs">
                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-300 mb-2">
                    Aspect ratio
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['9:16', '16:9', '1:1'] as AspectRatio[]).map((ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        onClick={() => setAspectRatio(ratio)}
                        className={`rounded-lg border py-2.5 font-mono font-medium transition-colors ${
                          aspectRatio === ratio
                            ? 'border-[#D9480F] bg-[#D9480F]/10 text-zinc-900 dark:text-zinc-100'
                            : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400'
                        }`}
                      >
                        {ratio}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-zinc-600 dark:text-zinc-400 mb-1">
                    Horizontal crop pan ({Math.round(cropX)}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={cropX}
                    onChange={(e) => setCropX(Number(e.target.value))}
                    className="w-full accent-[#D9480F]"
                  />
                </div>

                <div>
                  <label className="block text-zinc-600 dark:text-zinc-400 mb-1">
                    Vertical crop pan ({Math.round(cropY)}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={cropY}
                    onChange={(e) => setCropY(Number(e.target.value))}
                    className="w-full accent-[#D9480F]"
                  />
                </div>

                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-300 mb-2">
                    Export resolution (Plan max: {maxResolution.toUpperCase()})
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['720p', '1080p', '4k'] as ExportResolution[]).map((resOpt) => (
                      <button
                        key={resOpt}
                        type="button"
                        onClick={() => setResolution(resOpt)}
                        className={`rounded-lg border py-2 font-mono font-medium transition-colors ${
                          resolution === resOpt
                            ? 'border-[#D9480F] bg-[#D9480F]/10 text-zinc-900 dark:text-zinc-100'
                            : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400'
                        }`}
                      >
                        {resOpt.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={burnCaptions}
                    onChange={(e) => setBurnCaptions(e.target.checked)}
                    className="accent-[#D9480F]"
                  />
                  Burn captions into exported MP4 (libass)
                </label>

                <p className="text-[11px] leading-relaxed text-zinc-500">
                  Clicking Export MP4 saves your latest edits and runs FFmpeg on the server with
                  H.264/AAC encoding and faststart metadata.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
