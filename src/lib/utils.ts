export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function formatStatusLabel(status: string): string {
  const map: Record<string, string> = {
    draft: 'Ready to process',
    uploading: 'Uploading',
    queued: 'Queued',
    processing: 'Processing',
    extracting_audio: 'Extracting audio',
    transcribing: 'Transcribing',
    analyzing: 'Analyzing highlights',
    clipping: 'Rendering clips',
    completed: 'Completed',
    failed: 'Failed',
    ready: 'Ready',
    rendering: 'Exporting',
  };
  return map[status] ?? status;
}

export function getStatusTextColor(status: string): string {
  if (status === 'completed' || status === 'ready') {
    return 'text-emerald-700 dark:text-emerald-400';
  }
  if (status === 'failed') {
    return 'text-rose-700 dark:text-rose-400';
  }
  if (
    status === 'processing' ||
    status === 'queued' ||
    status === 'uploading' ||
    status === 'extracting_audio' ||
    status === 'transcribing' ||
    status === 'analyzing' ||
    status === 'clipping' ||
    status === 'rendering'
  ) {
    return 'text-amber-700 dark:text-amber-400';
  }
  return 'text-zinc-600 dark:text-zinc-400';
}
