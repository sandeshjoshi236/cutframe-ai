import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AspectRatio, CaptionStyle, ExportResolution, TranscriptSegment } from '../src/types/index.ts';

const execFileAsync = promisify(execFile);

export interface VideoMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export async function isFfmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function parseFrameRate(rateStr?: string): number {
  if (!rateStr) return 30;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num)) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const val = Number(rateStr);
  return Number.isFinite(val) && val > 0 ? val : 30;
}

export async function probeVideo(filePath: string): Promise<VideoMetadata> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 30000 },
  );

  const info = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      duration?: string;
    }>;
  };

  const streams = info.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    throw new Error('The uploaded file does not contain a readable video stream.');
  }

  const durationSec = Number(info.format?.duration ?? videoStream.duration ?? 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('Could not determine video duration. Please upload a valid video file.');
  }

  return {
    durationSec: Math.round(durationSec * 100) / 100,
    width: Number(videoStream.width ?? 1280),
    height: Number(videoStream.height ?? 720),
    fps: parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate),
    hasAudio: Boolean(audioStream),
  };
}

export async function isFfprobeAvailable(): Promise<boolean> {
  try {
    await execFileAsync('ffprobe', ['-version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export async function probeVideoIfAvailable(
  fileOrUrl: string,
  fallback?: Partial<VideoMetadata>,
): Promise<VideoMetadata> {
  const available = await isFfprobeAvailable();
  if (!available) {
    return {
      durationSec: Number.isFinite(fallback?.durationSec) && (fallback?.durationSec ?? 0) > 0
        ? Math.round((fallback!.durationSec as number) * 100) / 100
        : 0,
      width: Number.isFinite(fallback?.width) && (fallback?.width ?? 0) > 0
        ? Math.round(fallback!.width as number)
        : 0,
      height: Number.isFinite(fallback?.height) && (fallback?.height ?? 0) > 0
        ? Math.round(fallback!.height as number)
        : 0,
      fps: Number.isFinite(fallback?.fps) && (fallback?.fps ?? 0) > 0
        ? Math.round((fallback!.fps as number) * 100) / 100
        : 30,
      hasAudio: fallback?.hasAudio ?? true,
    };
  }
  return probeVideo(fileOrUrl);
}

export async function extractAudioForTranscription(
  videoPath: string,
  outAudioPath: string,
  maxSeconds = 900,
): Promise<void> {
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      videoPath,
      '-t',
      String(maxSeconds),
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '32k',
      '-f',
      'mp3',
      outAudioPath,
    ],
    { timeout: 120000 },
  );
}

export async function extractThumbnail(
  videoPath: string,
  outImagePath: string,
  timeSec: number,
): Promise<void> {
  const safeTime = Math.max(0, timeSec);
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-ss',
      safeTime.toFixed(2),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-q:v',
      '3',
      outImagePath,
    ],
    { timeout: 30000 },
  );
}

export function getTargetDimensions(
  aspectRatio: AspectRatio,
  resolution: ExportResolution,
): { width: number; height: number } {
  const scale = resolution === '4k' ? 2 : resolution === '1080p' ? 1.5 : 1;
  if (aspectRatio === '9:16') {
    return { width: Math.round(720 * scale), height: Math.round(1280 * scale) };
  }
  if (aspectRatio === '1:1') {
    return { width: Math.round(720 * scale), height: Math.round(720 * scale) };
  }
  return { width: Math.round(1280 * scale), height: Math.round(720 * scale) };
}

function buildCropScaleFilter(params: {
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  cropXPercent: number;
  cropYPercent: number;
}): string {
  const targetRatio = params.targetWidth / params.targetHeight;
  const sourceRatio =
    params.sourceHeight > 0 ? params.sourceWidth / params.sourceHeight : 16 / 9;

  let cropW = params.sourceWidth;
  let cropH = params.sourceHeight;
  if (sourceRatio > targetRatio) {
    cropW = Math.max(2, Math.floor((params.sourceHeight * targetRatio) / 2) * 2);
  } else {
    cropH = Math.max(2, Math.floor((params.sourceWidth / targetRatio) / 2) * 2);
  }

  const maxX = Math.max(0, params.sourceWidth - cropW);
  const maxY = Math.max(0, params.sourceHeight - cropH);
  const clampedX = Math.min(100, Math.max(0, params.cropXPercent)) / 100;
  const clampedY = Math.min(100, Math.max(0, params.cropYPercent)) / 100;
  const cropX = Math.floor(maxX * clampedX);
  const cropY = Math.floor(maxY * clampedY);

  return `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${params.targetWidth}:${params.targetHeight}:flags=lanczos,setsar=1`;
}

function hexToAssColor(hex: string, alpha = 1): string {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
  const r = full.slice(0, 2);
  const g = full.slice(2, 4);
  const b = full.slice(4, 6);
  const aByte = Math.round((1 - Math.max(0, Math.min(1, alpha))) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return `&H${aByte}${b}${g}${r}`.toUpperCase();
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function formatSrtTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.floor((clamped - Math.floor(clamped)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, ' ').trim();
}

export function writeAssSubtitleFile(params: {
  outPath: string;
  segments: TranscriptSegment[];
  clipStartTime: number;
  clipEndTime: number;
  style: CaptionStyle;
  width: number;
  height: number;
}): void {
  const { style, width, height, clipStartTime, clipEndTime } = params;
  const scaledFontSize = Math.max(
    18,
    Math.round((style.fontSize / 400) * Math.min(width, height) * (height > width ? 1.55 : 1.05)),
  );
  const primaryColor = hexToAssColor(style.textColor, 1);
  const highlightColor = hexToAssColor(style.highlightColor, 1);
  const backColor = hexToAssColor(
    style.backgroundColor,
    style.showBackground ? style.backgroundOpacity : 0,
  );
  const borderStyle = style.showBackground ? 3 : 1;
  const outlineWidth = style.showBackground ? 8 : 3;
  const marginV = Math.max(20, Math.round(((100 - style.positionY) / 100) * height));
  const safeFont = style.fontFamily.replace(/[,;]/g, '') || 'DejaVu Sans';

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${safeFont},${scaledFontSize},${primaryColor},${highlightColor},${style.showBackground ? backColor : '&H00000000'},${backColor},-1,0,0,0,100,100,0,0,${borderStyle},${outlineWidth},0,2,42,42,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events: string[] = [];
  for (const seg of params.segments) {
    const rawStart = seg.start - clipStartTime;
    const rawEnd = seg.end - clipStartTime;
    if (rawEnd <= 0.05 || rawStart >= clipEndTime - clipStartTime) continue;

    const start = Math.max(0, rawStart);
    const end = Math.min(clipEndTime - clipStartTime, rawEnd);
    const rawText = style.uppercase ? seg.text.toUpperCase() : seg.text;
    const safeText = escapeAssText(rawText);
    if (!safeText) continue;

    if (style.preset === 'kinetic_highlight' || style.preset === 'bold_impact') {
      const words = safeText.split(/\s+/).filter(Boolean);
      const chunkSize = 4;
      const totalDur = Math.max(0.2, end - start);
      const chunks: string[][] = [];
      for (let i = 0; i < words.length; i += chunkSize) {
        chunks.push(words.slice(i, i + chunkSize));
      }
      const chunkDur = totalDur / Math.max(1, chunks.length);
      chunks.forEach((chunk, ci) => {
        const cStart = start + ci * chunkDur;
        const cEnd = ci === chunks.length - 1 ? end : start + (ci + 1) * chunkDur;
        const formatted = chunk
          .map((w, wi) =>
            wi === 0 && style.animated ? `{\\c${highlightColor}}${w}{\\c${primaryColor}}` : w,
          )
          .join(' ');
        events.push(
          `Dialogue: 0,${formatAssTime(cStart)},${formatAssTime(cEnd)},Default,,0,0,0,,${formatted}`,
        );
      });
    } else {
      events.push(`Dialogue: 0,${formatAssTime(start)},${formatAssTime(end)},Default,,0,0,0,,${safeText}`);
    }
  }

  fs.writeFileSync(params.outPath, header + events.join('\n') + '\n', 'utf8');
}

export function buildSrtContent(
  segments: TranscriptSegment[],
  clipStartTime: number,
  clipEndTime: number,
): string {
  const lines: string[] = [];
  let idx = 1;
  for (const seg of segments) {
    const start = Math.max(0, seg.start - clipStartTime);
    const end = Math.min(clipEndTime - clipStartTime, seg.end - clipStartTime);
    if (end <= start + 0.05) continue;
    const text = seg.text.trim();
    if (!text) continue;
    lines.push(`${idx}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${text}\n`);
    idx += 1;
  }
  return lines.join('\n');
}

function escapeFilterPath(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

export async function renderClipWithFfmpeg(params: {
  sourcePath: string;
  outPath: string;
  startTime: number;
  endTime: number;
  sourceWidth: number;
  sourceHeight: number;
  aspectRatio: AspectRatio;
  cropXPercent: number;
  cropYPercent: number;
  resolution: ExportResolution;
  assSubtitlePath?: string;
}): Promise<void> {
  const target = getTargetDimensions(params.aspectRatio, params.resolution);
  const duration = Math.max(0.5, params.endTime - params.startTime);

  let filterGraph = buildCropScaleFilter({
    sourceWidth: params.sourceWidth,
    sourceHeight: params.sourceHeight,
    targetWidth: target.width,
    targetHeight: target.height,
    cropXPercent: params.cropXPercent,
    cropYPercent: params.cropYPercent,
  });

  if (params.assSubtitlePath && fs.existsSync(params.assSubtitlePath)) {
    filterGraph += `,ass='${escapeFilterPath(params.assSubtitlePath)}'`;
  }

  const crf = params.resolution === '4k' ? '20' : params.resolution === '1080p' ? '22' : '24';

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-ss',
      Math.max(0, params.startTime).toFixed(2),
      '-i',
      params.sourcePath,
      '-t',
      duration.toFixed(2),
      '-vf',
      filterGraph,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      crf,
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      params.outPath,
    ],
    { timeout: 180000 },
  );
}
