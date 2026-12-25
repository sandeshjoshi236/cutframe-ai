import crypto from 'node:crypto';
import path from 'node:path';
import {
  createClipRecord,
  deductCreditsAtomically,
  deleteClipsForProject,
  getAccountBundle,
  getProjectDetailOwned,
  saveTranscript,
  updateProcessingJob,
} from '../src/db/queries.ts';
import { DEFAULT_CAPTION_STYLE, type TranscriptSegment } from '../src/types/index.ts';
import {
  extractAudioForTranscription,
  extractThumbnail,
  isFfmpegAvailable,
  probeVideo,
  renderClipWithFfmpeg,
} from './ffmpeg.ts';
import { detectHighlightsFromTranscript, transcribeAudioFile } from './gemini.ts';
import {
  buildStorageKey,
  deleteSupabaseFiles,
  downloadSupabaseObjectToFile,
  isSupabaseStorageConfigured,
  getMissingSupabaseVars,
  makeTempFilePath,
  safeDeleteAbsFile,
  uploadFileToSupabase,
} from './storage.ts';

const queue: Array<{ jobId: string; projectId: string; profileId: string }> = [];
let activeCount = 0;
const MAX_CONCURRENT_JOBS = 2;

export function calculateCreditCost(durationSec: number): number {
  const minutes = Math.max(1, Math.ceil(durationSec / 60));
  return minutes * 5;
}

export function enqueueProcessingJob(jobId: string, projectId: string, profileId: string): void {
  queue.push({ jobId, projectId, profileId });
  drainQueue();
}

function drainQueue(): void {
  while (activeCount < MAX_CONCURRENT_JOBS && queue.length > 0) {
    const next = queue.shift()!;
    activeCount += 1;
    runJob(next.jobId, next.projectId, next.profileId)
      .catch((err) => {
        console.error('Unhandled pipeline error:', err);
      })
      .finally(() => {
        activeCount -= 1;
        drainQueue();
      });
  }
}

function sliceTranscriptForClip(
  segments: TranscriptSegment[],
  startTime: number,
  endTime: number,
): TranscriptSegment[] {
  return segments
    .filter((s) => s.end > startTime + 0.1 && s.start < endTime - 0.1)
    .map((s) => ({ ...s }));
}

async function runJob(jobId: string, projectId: string, profileId: string): Promise<void> {
  const tempFiles: string[] = [];

  try {
    if (!isSupabaseStorageConfigured()) {
      throw new Error(
        `Supabase Storage is not configured. Missing: ${getMissingSupabaseVars().join(', ')}.`,
      );
    }

    const ffmpegOk = await isFfmpegAvailable();
    if (!ffmpegOk) {
      throw new Error('FFmpeg is not installed on the processing server.');
    }

    const detail = await getProjectDetailOwned(projectId, profileId);
    if (!detail || !detail.video) {
      throw new Error('Uploaded video not found for this project.');
    }

    const account = await getAccountBundle(profileId);
    const maxClips = account.subscription?.maxClipsPerProject ?? 4;
    const defaultResolution = account.subscription?.maxExportResolution ?? '720p';

    const sourceExt = path.extname(detail.video.originalFilename).toLowerCase() || '.mp4';
    const tempSourcePath = makeTempFilePath(sourceExt);
    const tempAudioPath = makeTempFilePath('.mp3');
    tempFiles.push(tempSourcePath, tempAudioPath);

    await updateProcessingJob(jobId, {
      status: 'extracting_audio',
      progress: 8,
      currentStep: 'Downloading source video from Supabase Storage',
      logMessage: `Fetching ${detail.video.originalFilename} from private bucket...`,
    });

    await downloadSupabaseObjectToFile(detail.video.storageKey, tempSourcePath);

    await updateProcessingJob(jobId, {
      progress: 16,
      currentStep: 'Inspecting video metadata and extracting audio track',
      logMessage: `Probing ${detail.video.originalFilename} with ffprobe...`,
    });

    const meta = await probeVideo(tempSourcePath);
    if (!meta.hasAudio) {
      throw new Error(
        'This video has no audio track. AI transcription requires spoken audio to detect highlights.',
      );
    }

    const creditCost = calculateCreditCost(meta.durationSec);
    if ((account.credits?.balance ?? 0) < creditCost) {
      throw new Error(
        `Insufficient credits. Processing this video requires ${creditCost} credits, and your balance is ${account.credits?.balance ?? 0}.`,
      );
    }

    await extractAudioForTranscription(tempSourcePath, tempAudioPath, 900);

    await updateProcessingJob(jobId, {
      status: 'transcribing',
      progress: 34,
      currentStep: 'Transcribing speech with Gemini audio model',
      logMessage: 'Audio extracted (16 kHz mono MP3). Starting transcription...',
    });

    const transcriptResult = await transcribeAudioFile(tempAudioPath, meta.durationSec);
    await saveTranscript({
      projectId,
      language: transcriptResult.language,
      fullText: transcriptResult.fullText,
      segments: transcriptResult.segments,
      modelUsed: transcriptResult.modelUsed,
    });

    await updateProcessingJob(jobId, {
      status: 'analyzing',
      progress: 56,
      currentStep: 'Detecting highlight moments and scoring clips',
      logMessage: `Transcript ready (${transcriptResult.segments.length} timed segments). Analyzing highlights...`,
    });

    const candidates = await detectHighlightsFromTranscript({
      segments: transcriptResult.segments,
      durationSec: meta.durationSec,
      maxClips,
      videoTitle: detail.project.title,
    });

    // Billable stage reached: deduct credits atomically ONLY after AI analysis succeeds
    const deducted = await deductCreditsAtomically({
      profileId,
      projectId,
      amount: creditCost,
      reason: `AI clipping analysis for "${detail.project.title}"`,
    });
    if (!deducted) {
      throw new Error(
        `Could not reserve ${creditCost} credits. Please check your credit balance.`,
      );
    }

    await updateProcessingJob(jobId, {
      status: 'clipping',
      progress: 68,
      creditsDeducted: true,
      currentStep: `Cutting and reframing ${candidates.length} vertical clips with FFmpeg`,
      logMessage: `Deducted ${creditCost} credits. Rendering ${candidates.length} clip(s)...`,
    });

    // Clear previous clips for re-runs and remove old files from Supabase Storage
    const oldFiles = await deleteClipsForProject(projectId, profileId);
    const keysToDelete: Array<string | null> = [];
    for (const f of oldFiles) {
      keysToDelete.push(f.storageKey, f.exportKey, f.thumbnailKey);
    }
    if (keysToDelete.length > 0) {
      await deleteSupabaseFiles(keysToDelete);
    }

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const clipFileBase = crypto.randomUUID();
      const clipFilename = `${clipFileBase}.mp4`;
      const thumbFilename = `${clipFileBase}.jpg`;
      const tempClipPath = makeTempFilePath('.mp4');
      const tempThumbPath = makeTempFilePath('.jpg');

      try {
        await updateProcessingJob(jobId, {
          progress: 68 + Math.round(((i + 0.35) / candidates.length) * 28),
          currentStep: `Rendering clip ${i + 1} of ${candidates.length}: ${candidate.title}`,
        });

        await renderClipWithFfmpeg({
          sourcePath: tempSourcePath,
          outPath: tempClipPath,
          startTime: candidate.startTime,
          endTime: candidate.endTime,
          sourceWidth: meta.width,
          sourceHeight: meta.height,
          aspectRatio: '9:16',
          cropXPercent: 50,
          cropYPercent: 50,
          resolution: defaultResolution === '4k' ? '1080p' : defaultResolution,
        });

        const midpoint = candidate.startTime + (candidate.endTime - candidate.startTime) * 0.25;
        await extractThumbnail(tempSourcePath, tempThumbPath, midpoint);

        const clipStorageKey = buildStorageKey(profileId, projectId, 'clips', clipFilename);
        const thumbStorageKey = buildStorageKey(profileId, projectId, 'thumbnails', thumbFilename);

        await updateProcessingJob(jobId, {
          progress: 68 + Math.round(((i + 0.8) / candidates.length) * 28),
          currentStep: `Uploading clip ${i + 1} of ${candidates.length} to Supabase Storage`,
        });

        await uploadFileToSupabase(clipStorageKey, tempClipPath, 'video/mp4');
        await uploadFileToSupabase(thumbStorageKey, tempThumbPath, 'image/jpeg');

        const segSlice = sliceTranscriptForClip(
          transcriptResult.segments,
          candidate.startTime,
          candidate.endTime,
        );

        await createClipRecord({
          projectId,
          profileId,
          title: candidate.title,
          hookText: candidate.hookText,
          reasoning: candidate.reasoning,
          startTime: candidate.startTime,
          endTime: candidate.endTime,
          viralScore: candidate.viralScore,
          scoreBreakdown: candidate.scoreBreakdown,
          aspectRatio: '9:16',
          cropXPercent: 50,
          cropYPercent: 50,
          captionStyle: DEFAULT_CAPTION_STYLE,
          transcriptSegment: segSlice,
          storageKey: clipStorageKey,
          thumbnailKey: thumbStorageKey,
          exportResolution: defaultResolution,
        });
      } finally {
        safeDeleteAbsFile(tempClipPath);
        safeDeleteAbsFile(tempThumbPath);
      }
    }

    await updateProcessingJob(jobId, {
      status: 'completed',
      progress: 100,
      completed: true,
      currentStep: `Completed — ${candidates.length} clip(s) uploaded and ready to edit`,
      logMessage: `Finished generating and storing ${candidates.length} clip(s) in Supabase Storage.`,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'An unexpected error occurred during video processing.';
    console.error(`Processing job ${jobId} failed:`, error);
    await updateProcessingJob(jobId, {
      status: 'failed',
      currentStep: 'Processing failed',
      errorMessage: message,
      logMessage: `Error: ${message}`,
      completed: true,
    });
  } finally {
    for (const file of tempFiles) {
      safeDeleteAbsFile(file);
    }
  }
}
