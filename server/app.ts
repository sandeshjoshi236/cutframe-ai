import compression from 'compression';
import dotenv from 'dotenv';
import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { z } from 'zod';
import { isDatabaseConfigured } from '../src/db/index.ts';
import {
  adminAdjustUserCredits,
  adminUpdateUserRole,
  createProcessingJob,
  createProject,
  deleteProjectOwned,
  getAccountBundle,
  getAdminOverview,
  getClipOwned,
  getClipsForProjectOwned,
  getJobOwned,
  getProjectDetailOwned,
  getProjectOwned,
  listProjectsForProfile,
  saveUploadedVideoRecord,
  updateClipOwned,
  updateProfileName,
  updateProjectStatusOwned,
} from '../src/db/queries.ts';
import type { clips } from '../src/db/schema.ts';
import { isFirebaseAdminPrivilegedConfigured } from '../src/lib/firebase-admin.ts';
import { requireAdmin, requireAuth, type AuthRequest } from '../src/middleware/auth.ts';
import {
  DEFAULT_CAPTION_STYLE,
  PLAN_CATALOG,
  type AspectRatio,
  type CaptionStyle,
  type ExportResolution,
  type TranscriptSegment,
} from '../src/types/index.ts';
import {
  buildSrtContent,
  isFfmpegAvailable,
  probeVideo,
  probeVideoIfAvailable,
  renderClipWithFfmpeg,
  writeAssSubtitleFile,
} from './ffmpeg.ts';
import { isGeminiConfigured } from './gemini.ts';
import { calculateCreditCost, enqueueProcessingJob } from './pipeline.ts';
import {
  CHUNKS_DIR,
  TMP_DIR,
  buildStorageKey,
  createSignedMediaUrl,
  createSignedUploadUrlForKey,
  deleteSupabaseFiles,
  downloadSupabaseObjectToFile,
  ensureScratchDirs,
  formatSupabaseErrorMessage,
  getMissingSupabaseVars,
  getSupabaseBucket,
  isSupabaseStorageConfigured,
  makeSafeUploadId,
  makeTempFilePath,
  resolveCanonicalVideoMimeType,
  safeDeleteAbsFile,
  safeRemoveDir,
  uploadFileToSupabase,
  verifySupabaseBucketAccess,
  verifySupabaseObjectExists,
} from './storage.ts';
import {
  MAX_IMPORT_DURATION_SEC,
  downloadAuthorizedVideoToFile,
  inspectVideoUrl,
  isYouTubeApiConfigured,
} from './url-import.ts';

const require = createRequire(import.meta.url);
const createArchiver = require('archiver') as (
  format: 'zip',
  options?: { zlib?: { level?: number } },
) => import('archiver').Archiver;

dotenv.config();
try {
  ensureScratchDirs();
} catch {
  // Serverless environments create /tmp lazily on first write.
}

export const app = express();
app.set('trust proxy', 1);

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB (plan-gated; Free tier 250 MB)
const ALLOWED_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down and try again.' },
});

app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.path.endsWith('/download-all')) return false;
      return compression.filter(req, res);
    },
  }),
);
app.use('/api', apiLimiter);
app.use(express.json({ limit: '5mb' }));

// Scratch disk multer storage used strictly for legacy server-side uploads on persistent Node hosts
const directUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureScratchDirs();
    cb(null, TMP_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_EXTS.has(ext) ? ext : '.mp4';
    cb(null, `upload-${crypto.randomUUID()}${safeExt}`);
  },
});

const uploadSingleVideo = multer({
  storage: directUploadStorage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const okMime =
      !file.mimetype ||
      file.mimetype.startsWith('video/') ||
      file.mimetype === 'application/octet-stream';
    if (!ALLOWED_EXTS.has(ext) || !okMime) {
      cb(new Error('Unsupported video format. Please upload MP4, MOV, WebM, MKV, or M4V.'));
      return;
    }
    cb(null, true);
  },
});

const chunkUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureScratchDirs();
    cb(null, TMP_DIR);
  },
  filename: (_req, _file, cb) => cb(null, `chunk-${crypto.randomUUID()}`),
});

const uploadChunk = multer({
  storage: chunkUploadStorage,
  limits: { fileSize: 12 * 1024 * 1024 },
});

interface UploadSession {
  uploadId: string;
  profileId: string;
  projectId: string;
  originalFilename: string;
  mimeType: string;
  totalSize: number;
  totalChunks: number;
  safeExt: string;
  createdAt: number;
}
const uploadSessions = new Map<string, UploadSession>();

type ClipRow = typeof clips.$inferSelect;

async function serializeClip(row: ClipRow | null | undefined) {
  if (!row) return null;
  const exportSourceKey = row.exportKey || row.storageKey;
  const downloadName = `${row.title.replace(/[^\w\- ]+/g, '').trim() || 'clip'}.mp4`;

  const [streamUrl, thumbnailUrl, exportUrl] = await Promise.all([
    row.storageKey ? createSignedMediaUrl(row.storageKey, { ttlSeconds: 3600 }) : Promise.resolve(undefined),
    row.thumbnailKey ? createSignedMediaUrl(row.thumbnailKey, { ttlSeconds: 3600 }) : Promise.resolve(undefined),
    exportSourceKey
      ? createSignedMediaUrl(exportSourceKey, { downloadName, ttlSeconds: 3600 })
      : Promise.resolve(undefined),
  ]);

  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    hookText: row.hookText,
    reasoning: row.reasoning,
    startTime: Number(row.startTime),
    endTime: Number(row.endTime),
    durationSec: Number(row.durationSec),
    viralScore: row.viralScore,
    scoreBreakdown: row.scoreBreakdown,
    aspectRatio: row.aspectRatio,
    cropXPercent: Number(row.cropXPercent),
    cropYPercent: Number(row.cropYPercent),
    captionStyle: row.captionStyle,
    transcriptSegment: row.transcriptSegment ?? [],
    status: row.status,
    exportResolution: row.exportResolution,
    streamUrl,
    thumbnailUrl,
    exportUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isValidUuid(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

function assertSupabaseStorageReady(res: express.Response): boolean {
  const missing = getMissingSupabaseVars();
  if (missing.length > 0) {
    res.status(503).json({
      error: `Supabase Storage is not configured. Please add ${missing.join(', ')} to your server environment variables.`,
      missingEnvVars: missing,
      code: 'SUPABASE_NOT_CONFIGURED',
    });
    return false;
  }
  return true;
}

// Health & non-secret capability flags
app.get('/api/health', async (_req, res) => {
  const ffmpegAvailable = await isFfmpegAvailable();
  const missingSupabaseVars = getMissingSupabaseVars();
  res.json({
    ok: true,
    runtime: process.env['VERCEL'] ? 'vercel-serverless' : 'node-server',
    databaseConfigured: isDatabaseConfigured(),
    ffmpegAvailable,
    geminiConfigured: isGeminiConfigured(),
    firebaseAdminPrivilegedConfigured: isFirebaseAdminPrivilegedConfigured(),
    youtubeApiConfigured: isYouTubeApiConfigured(),
    stripeConfigured: false,
    checkoutEnabled: false,
    paidSubscriptionsEnabled: false,
    supabaseStorageConfigured: missingSupabaseVars.length === 0,
    supabaseBucket: getSupabaseBucket(),
    missingSupabaseVars,
  });
});

// Billing & subscriptions are intentionally disabled until a supported payment provider is configured
app.post('/api/billing/checkout', requireAuth, (_req: AuthRequest, res) => {
  res.status(503).json({
    error: 'Online checkout and paid subscriptions are disabled until a supported payment provider is configured.',
    checkoutEnabled: false,
  });
});

app.post('/api/subscriptions/checkout', requireAuth, (_req: AuthRequest, res) => {
  res.status(503).json({
    error: 'Online checkout and paid subscriptions are disabled until a supported payment provider is configured.',
    checkoutEnabled: false,
  });
});

app.post('/api/webhooks/stripe', (_req, res) => {
  res.status(503).json({
    error: 'Stripe webhooks are disabled because no payment provider is configured.',
  });
});

// Account & profile
app.get('/api/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const bundle = await getAccountBundle(req.profile!.id);
    const missingSupabaseVars = getMissingSupabaseVars();
    res.json({
      profile: bundle.profile,
      subscription: bundle.subscription,
      credits: bundle.credits,
      transactions: bundle.transactions,
      stats: bundle.stats,
      plans: PLAN_CATALOG,
      capabilities: {
        stripeConfigured: false,
        checkoutEnabled: false,
        paidSubscriptionsEnabled: false,
        supabaseStorageConfigured: missingSupabaseVars.length === 0,
        missingSupabaseVars,
        geminiConfigured: isGeminiConfigured(),
        firebaseAdminPrivilegedConfigured: isFirebaseAdminPrivilegedConfigured(),
        youtubeApiConfigured: isYouTubeApiConfigured(),
      },
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load profile.' });
  }
});

app.put('/api/me', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({ fullName: z.string().trim().min(1).max(100) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid display name.' });
    return;
  }
  try {
    const updated = await updateProfileName(req.profile!.id, parsed.data.fullName);
    res.json({ profile: updated });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to update profile.' });
  }
});

// Projects
app.get('/api/projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await listProjectsForProfile(req.profile!.id);
    const items = await Promise.all(
      rows.map(async (p) => {
        const thumbnailUrl = p.firstThumbnailKey
          ? await createSignedMediaUrl(p.firstThumbnailKey, { ttlSeconds: 3600 })
          : null;
        return {
          id: p.id,
          title: p.title,
          description: p.description,
          status: p.status,
          sourceDurationSec: Number(p.sourceDurationSec),
          creditCost: p.creditCost,
          errorMessage: p.errorMessage,
          createdAt: p.createdAt.toISOString(),
          updatedAt: p.updatedAt.toISOString(),
          clipCount: p.clipCount,
          thumbnailUrl: thumbnailUrl ?? null,
          video: p.video
            ? {
                id: p.video.id,
                projectId: p.video.projectId,
                originalFilename: p.video.originalFilename,
                mimeType: p.video.mimeType,
                sizeBytes: p.video.sizeBytes,
                durationSec: Number(p.video.durationSec),
                width: p.video.width,
                height: p.video.height,
                fps: Number(p.video.fps),
                hasAudio: p.video.hasAudio,
                uploadedAt: p.video.uploadedAt.toISOString(),
              }
            : null,
          latestJob: p.latestJob
            ? {
                ...p.latestJob,
                startedAt: p.latestJob.startedAt?.toISOString() ?? null,
                completedAt: p.latestJob.completedAt?.toISOString() ?? null,
                createdAt: p.latestJob.createdAt.toISOString(),
              }
            : null,
        };
      }),
    );
    res.json({ projects: items });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load projects.' });
  }
});

app.post('/api/projects', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Project title is required (up to 120 characters).' });
    return;
  }
  try {
    const project = await createProject({
      profileId: req.profile!.id,
      title: parsed.data.title,
      description: parsed.data.description ?? null,
    });
    res.status(201).json({ project });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to create project.' });
  }
});

app.get('/api/projects/:id', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid project ID.' });
    return;
  }
  try {
    const detail = await getProjectDetailOwned(req.params.id, req.profile!.id);
    if (!detail) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const [videoStreamUrl, serializedClips] = await Promise.all([
      detail.video
        ? createSignedMediaUrl(detail.video.storageKey, { ttlSeconds: 3600 })
        : Promise.resolve(undefined),
      Promise.all(detail.clips.map((c) => serializeClip(c))),
    ]);

    res.json({
      project: {
        id: detail.project.id,
        title: detail.project.title,
        description: detail.project.description,
        status: detail.project.status,
        sourceDurationSec: Number(detail.project.sourceDurationSec),
        creditCost: detail.project.creditCost,
        errorMessage: detail.project.errorMessage,
        createdAt: detail.project.createdAt.toISOString(),
        updatedAt: detail.project.updatedAt.toISOString(),
        video: detail.video
          ? {
              id: detail.video.id,
              projectId: detail.video.projectId,
              originalFilename: detail.video.originalFilename,
              mimeType: detail.video.mimeType,
              sizeBytes: detail.video.sizeBytes,
              durationSec: Number(detail.video.durationSec),
              width: detail.video.width,
              height: detail.video.height,
              fps: Number(detail.video.fps),
              hasAudio: detail.video.hasAudio,
              streamUrl: videoStreamUrl,
              uploadedAt: detail.video.uploadedAt.toISOString(),
            }
          : null,
        transcript: detail.transcript
          ? {
              id: detail.transcript.id,
              language: detail.transcript.language,
              fullText: detail.transcript.fullText,
              segments: detail.transcript.segments,
              modelUsed: detail.transcript.modelUsed,
            }
          : null,
        clips: serializedClips.filter(Boolean),
        latestJob: detail.latestJob
          ? {
              ...detail.latestJob,
              startedAt: detail.latestJob.startedAt?.toISOString() ?? null,
              completedAt: detail.latestJob.completedAt?.toISOString() ?? null,
              createdAt: detail.latestJob.createdAt.toISOString(),
            }
          : null,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load project.' });
  }
});

app.delete('/api/projects/:id', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid project ID.' });
    return;
  }
  try {
    const deleted = await deleteProjectOwned(req.params.id, req.profile!.id);
    if (!deleted) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    await deleteSupabaseFiles(deleted.fileKeys);
    res.json({ deletedId: deleted.deletedId });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to delete project.' });
  }
});

// Legacy single-shot multipart upload endpoint (POST /api/upload) -> Supabase Storage (persistent hosts)
app.post('/api/upload', requireAuth, (req: AuthRequest, res) => {
  if (!assertSupabaseStorageReady(res)) return;

  uploadSingleVideo.single('video')(req, res, async (err) => {
    if (err) {
      res.status(400).json({ error: err.message || 'Upload failed.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No video file provided.' });
      return;
    }

    const tempPath = req.file.path;
    let uploadedKey: string | null = null;
    try {
      const meta = await probeVideoIfAvailable(tempPath);
      const rawTitle =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 120)
          : path.parse(req.file.originalname).name.slice(0, 120);

      let projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : '';
      if (projectId && isValidUuid(projectId)) {
        const owned = await getProjectOwned(projectId, req.profile!.id);
        if (!owned) {
          res.status(404).json({ error: 'Target project not found.' });
          return;
        }
      } else {
        const created = await createProject({
          profileId: req.profile!.id,
          title: rawTitle || 'Untitled Video',
          status: 'draft',
        });
        projectId = created.id;
      }

      const ext = path.extname(req.file.originalname).toLowerCase();
      const safeExt = ALLOWED_EXTS.has(ext) ? ext : '.mp4';
      const storageKey = buildStorageKey(
        req.profile!.id,
        projectId,
        'source',
        `${crypto.randomUUID()}${safeExt}`,
      );
      const mimeType = resolveCanonicalVideoMimeType(req.file.originalname, req.file.mimetype);

      await uploadFileToSupabase(storageKey, tempPath, mimeType);
      uploadedKey = storageKey;

      const video = await saveUploadedVideoRecord({
        projectId,
        profileId: req.profile!.id,
        originalFilename: path.basename(req.file.originalname),
        storageKey,
        mimeType,
        sizeBytes: req.file.size,
        durationSec: meta.durationSec,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        hasAudio: meta.hasAudio,
      });

      const streamUrl = await createSignedMediaUrl(video.storageKey, { ttlSeconds: 3600 });

      res.status(201).json({
        projectId,
        video: {
          ...video,
          durationSec: Number(video.durationSec),
          fps: Number(video.fps),
          estimatedCredits: calculateCreditCost(meta.durationSec),
          streamUrl,
        },
      });
    } catch (error) {
      if (uploadedKey) {
        await deleteSupabaseFiles([uploadedKey]);
      }
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Uploaded file could not be stored.',
      });
    } finally {
      safeDeleteAbsFile(tempPath);
    }
  });
});

// Primary upload initialization: issues a private, time-limited Supabase Storage signed upload URL
// so browsers upload directly to Supabase Storage (works on Vercel Serverless & bypasses 4.5 MB body cap).
app.post('/api/upload/init', requireAuth, async (req: AuthRequest, res) => {
  if (!assertSupabaseStorageReady(res)) return;

  const schema = z.object({
    filename: z.string().trim().min(1).max(200),
    mimeType: z.string().trim().max(100).optional(),
    totalSize: z.number().int().positive().max(MAX_UPLOAD_BYTES),
    totalChunks: z.number().int().positive().max(500).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    preferMode: z.enum(['signed', 'chunked']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid upload details. Check that the file is non-empty and under 500 MB.',
    });
    return;
  }

  const ext = path.extname(parsed.data.filename).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) {
    res.status(400).json({
      error: 'Unsupported format. Please upload MP4, MOV, WebM, MKV, or M4V.',
    });
    return;
  }

  const canonicalMime = resolveCanonicalVideoMimeType(parsed.data.filename, parsed.data.mimeType);
  if (
    parsed.data.mimeType &&
    parsed.data.mimeType.trim() &&
    !parsed.data.mimeType.toLowerCase().startsWith('video/') &&
    parsed.data.mimeType.toLowerCase() !== 'application/octet-stream'
  ) {
    res.status(400).json({
      error: `Invalid MIME type "${parsed.data.mimeType}". Please select a valid video file.`,
    });
    return;
  }

  let account;
  try {
    account = await getAccountBundle(req.profile!.id);
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : 'Could not load your account plan limits.',
      code: 'DATABASE_ERROR',
    });
    return;
  }

  const planKey = account.subscription?.plan ?? 'free';
  const maxMb = PLAN_CATALOG[planKey]?.maxUploadMb ?? 250;
  if (parsed.data.totalSize > maxMb * 1024 * 1024) {
    res.status(400).json({
      error: `Your ${PLAN_CATALOG[planKey].name} plan supports uploads up to ${maxMb} MB.`,
    });
    return;
  }

  // Verify the Supabase bucket actually exists and credentials work before creating a project row.
  const bucketCheck = await verifySupabaseBucketAccess();
  if (!bucketCheck.ok) {
    res.status(503).json({
      error: bucketCheck.error || `Cannot access Supabase Storage bucket "${bucketCheck.bucket}".`,
      code: 'SUPABASE_BUCKET_ERROR',
      bucket: bucketCheck.bucket,
    });
    return;
  }

  if (
    typeof bucketCheck.fileSizeLimitBytes === 'number' &&
    bucketCheck.fileSizeLimitBytes > 0 &&
    parsed.data.totalSize > bucketCheck.fileSizeLimitBytes
  ) {
    const bucketMb = (bucketCheck.fileSizeLimitBytes / (1024 * 1024)).toFixed(0);
    const fileMb = (parsed.data.totalSize / (1024 * 1024)).toFixed(1);
    res.status(413).json({
      error: `This video is ${fileMb} MB, which exceeds your Supabase "${bucketCheck.bucket}" bucket file size limit (${bucketMb} MB). Raise the bucket limit in Supabase Storage settings.`,
      code: 'BUCKET_FILE_SIZE_LIMIT',
    });
    return;
  }

  let createdProjectId: string | null = null;
  try {
    const projectTitle =
      parsed.data.title || path.parse(parsed.data.filename).name.slice(0, 120) || 'Untitled Video';
    const project = await createProject({
      profileId: req.profile!.id,
      title: projectTitle,
      status: 'uploading',
    });
    createdProjectId = project.id;

    const uploadId = makeSafeUploadId();
    const safeOriginal = path.basename(parsed.data.filename);
    const storageKey = buildStorageKey(
      req.profile!.id,
      project.id,
      'source',
      `${crypto.randomUUID()}${ext}`,
    );

    // Direct browser -> Supabase signed upload works reliably on Vercel Serverless and persistent Node servers.
    if (parsed.data.preferMode !== 'chunked') {
      const signed = await createSignedUploadUrlForKey(storageKey);
      res.status(201).json({
        uploadMode: 'supabase-signed',
        uploadId,
        projectId: project.id,
        storageKey: signed.path,
        signedUrl: signed.signedUrl,
        token: signed.token,
        bucket: signed.bucket,
        mimeType: canonicalMime,
        originalFilename: safeOriginal,
        totalSize: parsed.data.totalSize,
      });
      return;
    }

    // Legacy chunked fallback (only for persistent single-node servers)
    if (process.env['VERCEL']) {
      res.status(400).json({
        error: 'Server-side chunked upload is not supported on serverless hosting. Use direct signed upload.',
      });
      return;
    }

    const sessionDir = path.join(CHUNKS_DIR, uploadId);
    fs.mkdirSync(sessionDir, { recursive: true });
    uploadSessions.set(uploadId, {
      uploadId,
      profileId: req.profile!.id,
      projectId: project.id,
      originalFilename: safeOriginal,
      mimeType: canonicalMime,
      totalSize: parsed.data.totalSize,
      totalChunks: parsed.data.totalChunks ?? 1,
      safeExt: ext,
      createdAt: Date.now(),
    });

    res.status(201).json({
      uploadMode: 'chunked',
      uploadId,
      projectId: project.id,
      storageKey,
      mimeType: canonicalMime,
    });
  } catch (error) {
    if (createdProjectId) {
      await deleteProjectOwned(createdProjectId, req.profile!.id).catch(() => {});
    }
    const rawMsg = error instanceof Error ? error.message : 'Failed to initialize upload session.';
    console.error('Upload init failed:', rawMsg, error);
    res.status(500).json({
      error: formatSupabaseErrorMessage(rawMsg, getSupabaseBucket(), process.env['SUPABASE_URL']),
      code: 'UPLOAD_INIT_FAILED',
    });
  }
});

app.post('/api/upload/chunk', requireAuth, (req: AuthRequest, res) => {
  uploadChunk.single('chunk')(req, res, (err) => {
    if (err || !req.file) {
      res.status(400).json({ error: err?.message || 'Chunk upload failed.' });
      return;
    }

    const uploadId = String(req.body?.uploadId || '');
    const chunkIndex = Number(req.body?.chunkIndex);
    const session = uploadSessions.get(uploadId);

    if (!session || session.profileId !== req.profile!.id) {
      safeDeleteAbsFile(req.file.path);
      res.status(404).json({
        error: 'Upload session not found. Please retry the upload.',
      });
      return;
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      safeDeleteAbsFile(req.file.path);
      res.status(400).json({ error: 'Invalid chunk index.' });
      return;
    }

    const destPath = path.join(CHUNKS_DIR, uploadId, `part-${String(chunkIndex).padStart(5, '0')}`);
    fs.renameSync(req.file.path, destPath);
    res.json({ ok: true, chunkIndex });
  });
});

app.post('/api/upload/complete', requireAuth, async (req: AuthRequest, res) => {
  if (!assertSupabaseStorageReady(res)) return;

  // Branch 1: Direct Supabase signed upload completion (stateless & serverless-safe)
  const signedSchema = z.object({
    uploadMode: z.literal('supabase-signed').optional(),
    projectId: z.string().uuid(),
    storageKey: z.string().trim().min(5).max(500),
    originalFilename: z.string().trim().min(1).max(200),
    mimeType: z.string().trim().max(100).optional(),
    sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
    durationSec: z.number().min(0).max(24 * 3600).optional(),
    width: z.number().int().min(0).max(16384).optional(),
    height: z.number().int().min(0).max(16384).optional(),
    fps: z.number().min(0).max(240).optional(),
    hasAudio: z.boolean().optional(),
  });

  if (req.body?.projectId && req.body?.storageKey) {
    const parsed = signedSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid upload completion payload.' });
      return;
    }

    const { projectId, storageKey, originalFilename, sizeBytes } = parsed.data;
    const expectedPrefix = `users/${req.profile!.id}/projects/${projectId}/source/`;
    if (!storageKey.startsWith(expectedPrefix) || storageKey.includes('..')) {
      res.status(403).json({ error: 'Storage path does not belong to this user or project.' });
      return;
    }

    try {
      const owned = await getProjectOwned(projectId, req.profile!.id);
      if (!owned) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }

      const verify = await verifySupabaseObjectExists(storageKey);
      if (!verify.exists) {
        await updateProjectStatusOwned(
          projectId,
          req.profile!.id,
          'failed',
          'Uploaded file was not found in Supabase Storage.',
        ).catch(() => {});
        res.status(400).json({
          error:
            'The uploaded video could not be found in Supabase Storage. Please retry the upload.',
          code: 'OBJECT_NOT_FOUND',
        });
        return;
      }

      const canonicalMime = resolveCanonicalVideoMimeType(
        originalFilename,
        parsed.data.mimeType || verify.contentType,
      );
      const actualSize = verify.sizeBytes && verify.sizeBytes > 0 ? verify.sizeBytes : sizeBytes;

      // Probe via a short-lived signed read URL when FFprobe is available (avoids downloading large files to disk).
      const signedReadUrl = await createSignedMediaUrl(storageKey, { ttlSeconds: 300 });
      const fallbackMeta = {
        durationSec: parsed.data.durationSec ?? 0,
        width: parsed.data.width ?? 0,
        height: parsed.data.height ?? 0,
        fps: parsed.data.fps ?? 30,
        hasAudio: parsed.data.hasAudio ?? true,
      };

      let meta = fallbackMeta;
      if (signedReadUrl) {
        try {
          meta = await probeVideoIfAvailable(signedReadUrl, fallbackMeta);
        } catch (probeErr) {
          // If client gave valid duration, only fail if ffprobe explicitly sees no video stream.
          const msg = probeErr instanceof Error ? probeErr.message : '';
          if (msg.includes('does not contain a readable video stream')) {
            await deleteSupabaseFiles([storageKey]);
            await updateProjectStatusOwned(projectId, req.profile!.id, 'failed', msg).catch(() => {});
            res.status(400).json({ error: msg });
            return;
          }
          console.warn('FFprobe signed-URL fallback used:', msg);
          meta = fallbackMeta;
        }
      }

      const video = await saveUploadedVideoRecord({
        projectId,
        profileId: req.profile!.id,
        originalFilename: path.basename(originalFilename),
        storageKey,
        mimeType: canonicalMime,
        sizeBytes: actualSize,
        durationSec: meta.durationSec,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        hasAudio: meta.hasAudio,
      });

      const streamUrl = await createSignedMediaUrl(video.storageKey, { ttlSeconds: 3600 });
      res.status(201).json({
        projectId,
        video: {
          ...video,
          durationSec: Number(video.durationSec),
          fps: Number(video.fps),
          estimatedCredits: calculateCreditCost(meta.durationSec),
          streamUrl,
        },
      });
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to finalize uploaded video.';
      console.error('Signed upload completion failed:', msg, error);
      res.status(500).json({ error: msg, code: 'UPLOAD_COMPLETE_FAILED' });
      return;
    }
  }

  // Branch 2: Legacy chunked upload completion
  const uploadId = String(req.body?.uploadId || '');
  const session = uploadSessions.get(uploadId);
  if (!session || session.profileId !== req.profile!.id) {
    res.status(404).json({ error: 'Upload session not found or already finalized.' });
    return;
  }

  const sessionDir = path.join(CHUNKS_DIR, uploadId);
  const assembledPath = makeTempFilePath(session.safeExt);
  let uploadedKey: string | null = null;

  try {
    const writeStream = fs.createWriteStream(assembledPath);
    let assembledBytes = 0;

    for (let i = 0; i < session.totalChunks; i++) {
      const partPath = path.join(sessionDir, `part-${String(i).padStart(5, '0')}`);
      if (!fs.existsSync(partPath)) {
        writeStream.destroy();
        res.status(400).json({ error: `Missing upload chunk ${i + 1}. Please retry upload.` });
        return;
      }
      const partStat = fs.statSync(partPath);
      assembledBytes += partStat.size;
      await new Promise<void>((resolve, reject) => {
        const readStream = fs.createReadStream(partPath);
        readStream.on('error', reject);
        readStream.on('end', resolve);
        readStream.pipe(writeStream, { end: false });
      });
    }

    await new Promise<void>((resolve, reject) => {
      writeStream.on('finish', resolve);
      writeStream.on('error', reject);
      writeStream.end();
    });

    const meta = await probeVideo(assembledPath);
    const storageKey = buildStorageKey(
      req.profile!.id,
      session.projectId,
      'source',
      `${crypto.randomUUID()}${session.safeExt}`,
    );

    await uploadFileToSupabase(storageKey, assembledPath, session.mimeType);
    uploadedKey = storageKey;

    const video = await saveUploadedVideoRecord({
      projectId: session.projectId,
      profileId: req.profile!.id,
      originalFilename: session.originalFilename,
      storageKey,
      mimeType: session.mimeType,
      sizeBytes: assembledBytes,
      durationSec: meta.durationSec,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      hasAudio: meta.hasAudio,
    });

    const streamUrl = await createSignedMediaUrl(video.storageKey, { ttlSeconds: 3600 });

    res.status(201).json({
      projectId: session.projectId,
      video: {
        ...video,
        durationSec: Number(video.durationSec),
        fps: Number(video.fps),
        estimatedCredits: calculateCreditCost(meta.durationSec),
        streamUrl,
      },
    });
  } catch (error) {
    if (uploadedKey) {
      await deleteSupabaseFiles([uploadedKey]);
    }
    res.status(400).json({
      error: error instanceof Error ? error.message : 'Failed to validate or store uploaded video.',
    });
  } finally {
    safeDeleteAbsFile(assembledPath);
    uploadSessions.delete(uploadId);
    safeRemoveDir(sessionDir);
  }
});

// Authorized URL video import jobs (strictly scoped to profileId)
interface ImportJobState {
  id: string;
  profileId: string;
  projectId: string;
  sourceUrl: string;
  title: string;
  status: 'validating' | 'downloading' | 'probing' | 'uploading' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  step: string;
  downloadedBytes: number;
  totalBytes: number | null;
  durationSec: number | null;
  errorMessage: string | null;
  updatedAt: number;
  controller: AbortController;
}

const importJobs = new Map<string, ImportJobState>();

function pruneOldImportJobs() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, job] of importJobs.entries()) {
    if (
      job.updatedAt < cutoff &&
      (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled')
    ) {
      importJobs.delete(id);
    }
  }
}

function serializeImportJob(job: ImportJobState) {
  return {
    importId: job.id,
    projectId: job.projectId,
    title: job.title,
    status: job.status,
    progress: job.progress,
    step: job.step,
    downloadedBytes: job.downloadedBytes,
    totalBytes: job.totalBytes,
    durationSec: job.durationSec,
    errorMessage: job.errorMessage,
  };
}

async function executeImportJob(job: ImportJobState, maxBytes: number): Promise<void> {
  const tempPath = makeTempFilePath('.mp4');
  let uploadedKey: string | null = null;
  try {
    job.status = 'downloading';
    job.progress = 10;
    job.step = 'Downloading video stream...';
    job.updatedAt = Date.now();

    const downloaded = await downloadAuthorizedVideoToFile(job.sourceUrl, tempPath, {
      maxBytes,
      signal: job.controller.signal,
      onProgress: (downloadedBytes, totalBytes) => {
        job.downloadedBytes = downloadedBytes;
        job.totalBytes = totalBytes;
        if (totalBytes && totalBytes > 0) {
          const ratio = Math.min(1, downloadedBytes / totalBytes);
          job.progress = Math.round(10 + ratio * 62);
        } else {
          job.progress = Math.min(68, 10 + Math.floor(downloadedBytes / (2 * 1024 * 1024)));
        }
        job.step = 'Downloading video stream...';
        job.updatedAt = Date.now();
      },
    });

    job.status = 'probing';
    job.progress = 76;
    job.step = 'Validating video & audio streams...';
    job.updatedAt = Date.now();

    const meta = await probeVideoIfAvailable(tempPath);
    if (meta.durationSec > MAX_IMPORT_DURATION_SEC) {
      throw new Error(
        `Video duration (${Math.round(meta.durationSec / 60)} min) exceeds the 120 minute import limit.`,
      );
    }

    job.durationSec = meta.durationSec;
    job.status = 'uploading';
    job.progress = 85;
    job.step = 'Uploading video to private Supabase Storage...';
    job.updatedAt = Date.now();

    const safeExt = ALLOWED_EXTS.has(downloaded.ext) ? downloaded.ext : '.mp4';
    const canonicalMime = resolveCanonicalVideoMimeType(downloaded.filename, downloaded.contentType);
    const storageKey = buildStorageKey(
      job.profileId,
      job.projectId,
      'source',
      `${crypto.randomUUID()}${safeExt}`,
    );

    await uploadFileToSupabase(storageKey, tempPath, canonicalMime);
    uploadedKey = storageKey;

    job.progress = 95;
    job.step = 'Saving project metadata...';
    job.updatedAt = Date.now();

    await saveUploadedVideoRecord({
      projectId: job.projectId,
      profileId: job.profileId,
      originalFilename: downloaded.filename,
      storageKey,
      mimeType: canonicalMime,
      sizeBytes: downloaded.sizeBytes,
      durationSec: meta.durationSec,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      hasAudio: meta.hasAudio,
    });

    job.status = 'completed';
    job.progress = 100;
    job.step = 'Import complete.';
    job.updatedAt = Date.now();
  } catch (err) {
    if (uploadedKey) {
      await deleteSupabaseFiles([uploadedKey]);
    }
    const message = err instanceof Error ? err.message : 'Failed to import video from URL.';
    const cancelled = job.controller.signal.aborted && message.toLowerCase().includes('cancel');
    job.status = cancelled ? 'cancelled' : 'failed';
    job.errorMessage = message;
    job.step = cancelled ? 'Import cancelled.' : 'Import failed.';
    job.updatedAt = Date.now();
    await updateProjectStatusOwned(job.projectId, job.profileId, 'failed', message).catch(() => {});
  } finally {
    safeDeleteAbsFile(tempPath);
  }
}

app.post('/api/import/inspect', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    url: z.string().trim().min(3).max(2048),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please paste a valid video URL (e.g. https://example.com/video.mp4 or a YouTube link).' });
    return;
  }

  try {
    const account = await getAccountBundle(req.profile!.id);
    const planKey = account.subscription?.plan ?? 'free';
    const maxBytes = Math.min(PLAN_CATALOG[planKey].maxUploadMb * 1024 * 1024, MAX_UPLOAD_BYTES);
    const result = await inspectVideoUrl(parsed.data.url, maxBytes);
    res.json(result);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : 'Could not validate this video URL.',
    });
  }
});

app.post('/api/import/start', requireAuth, async (req: AuthRequest, res) => {
  if (!assertSupabaseStorageReady(res)) return;

  const schema = z.object({
    url: z.string().trim().min(3).max(2048),
    title: z.string().trim().min(1).max(120).optional(),
    authorized: z.literal(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Please provide a valid URL and confirm you own or are authorized to import this video.',
    });
    return;
  }

  pruneOldImportJobs();

  const bucketCheck = await verifySupabaseBucketAccess();
  if (!bucketCheck.ok) {
    res.status(503).json({
      error: bucketCheck.error || `Cannot access Supabase Storage bucket "${bucketCheck.bucket}".`,
      code: 'SUPABASE_BUCKET_ERROR',
    });
    return;
  }

  const account = await getAccountBundle(req.profile!.id);
  const planKey = account.subscription?.plan ?? 'free';
  const maxBytes = Math.min(PLAN_CATALOG[planKey].maxUploadMb * 1024 * 1024, MAX_UPLOAD_BYTES);

  let preview: Awaited<ReturnType<typeof inspectVideoUrl>>;
  try {
    preview = await inspectVideoUrl(parsed.data.url, maxBytes);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : 'Could not validate this video URL.',
    });
    return;
  }

  if (!preview.canImport) {
    res.status(422).json({
      error: preview.reason || 'This video URL cannot be imported automatically.',
      sourceType: preview.sourceType,
    });
    return;
  }

  const projectTitle = (parsed.data.title || preview.title || 'Imported Video').slice(0, 120);
  const project = await createProject({
    profileId: req.profile!.id,
    title: projectTitle,
    description: `Imported from authorized URL: ${preview.normalizedUrl}`,
    status: 'uploading',
  });

  const importId = crypto.randomUUID();
  const job: ImportJobState = {
    id: importId,
    profileId: req.profile!.id,
    projectId: project.id,
    sourceUrl: preview.normalizedUrl,
    title: projectTitle,
    status: 'validating',
    progress: 5,
    step: 'Validating authorized video link...',
    downloadedBytes: 0,
    totalBytes: preview.sizeBytes ?? null,
    durationSec: null,
    errorMessage: null,
    updatedAt: Date.now(),
    controller: new AbortController(),
  };
  importJobs.set(importId, job);

  // On Vercel Serverless, background work after res.json() is halted, so run in-request cleanly.
  if (process.env['VERCEL']) {
    await executeImportJob(job, maxBytes);
    if (job.status === 'completed') {
      res.status(201).json(serializeImportJob(job));
    } else {
      res.status(400).json({
        ...serializeImportJob(job),
        error: job.errorMessage || 'Video import failed.',
      });
    }
    return;
  }

  res.status(202).json(serializeImportJob(job));
  void executeImportJob(job, maxBytes);
});

app.get('/api/import/status/:importId', requireAuth, (req: AuthRequest, res) => {
  const job = importJobs.get(req.params.importId);
  if (!job || job.profileId !== req.profile!.id) {
    res.status(404).json({ error: 'Import job not found.' });
    return;
  }
  res.json(serializeImportJob(job));
});

app.post('/api/import/cancel/:importId', requireAuth, (req: AuthRequest, res) => {
  const job = importJobs.get(req.params.importId);
  if (!job || job.profileId !== req.profile!.id) {
    res.status(404).json({ error: 'Import job not found.' });
    return;
  }
  if (
    job.status === 'validating' ||
    job.status === 'downloading' ||
    job.status === 'probing'
  ) {
    job.controller.abort();
    job.status = 'cancelled';
    job.step = 'Cancelling import...';
    job.errorMessage = 'Import cancelled.';
    job.updatedAt = Date.now();
  }
  res.json(serializeImportJob(job));
});

// Trigger background AI clipping pipeline
app.post('/api/projects/:id/process', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid project ID.' });
    return;
  }
  if (!assertSupabaseStorageReady(res)) return;

  try {
    const ffmpegOk = await isFfmpegAvailable();
    if (!ffmpegOk) {
      res.status(503).json({
        error:
          'FFmpeg is not installed on this serverless runtime. Your video is saved safely in Supabase Storage—connect a persistent worker/backend host with FFmpeg to run AI clipping.',
        code: 'FFMPEG_UNAVAILABLE',
      });
      return;
    }

    const detail = await getProjectDetailOwned(req.params.id, req.profile!.id);
    if (!detail) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!detail.video) {
      res.status(400).json({ error: 'Upload a video to this project before processing.' });
      return;
    }
    if (!detail.video.hasAudio) {
      res.status(400).json({
        error: 'No audio track detected in this video. AI clipping requires spoken audio.',
      });
      return;
    }

    const estimatedCredits = calculateCreditCost(Number(detail.video.durationSec));
    const account = await getAccountBundle(req.profile!.id);
    if ((account.credits?.balance ?? 0) < estimatedCredits) {
      res.status(402).json({
        error: `Insufficient credits. This video requires ${estimatedCredits} credits and you have ${account.credits?.balance ?? 0}.`,
      });
      return;
    }

    if (!isGeminiConfigured()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server environment variables.',
      });
      return;
    }

    const job = await createProcessingJob(detail.project.id, req.profile!.id);
    enqueueProcessingJob(job.id, detail.project.id, req.profile!.id);

    res.status(202).json({
      job: {
        ...job,
        startedAt: job.startedAt?.toISOString() ?? null,
        completedAt: job.completedAt?.toISOString() ?? null,
        createdAt: job.createdAt.toISOString(),
      },
      estimatedCredits,
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to start processing job.',
    });
  }
});

// Job status polling
app.get('/api/jobs/:id', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid job ID.' });
    return;
  }
  try {
    const job = await getJobOwned(req.params.id, req.profile!.id);
    if (!job) {
      res.status(404).json({ error: 'Processing job not found.' });
      return;
    }
    res.json({
      job: {
        ...job,
        startedAt: job.startedAt?.toISOString() ?? null,
        completedAt: job.completedAt?.toISOString() ?? null,
        createdAt: job.createdAt.toISOString(),
      },
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load job.' });
  }
});

// Project clips
app.get('/api/projects/:id/clips', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid project ID.' });
    return;
  }
  try {
    const rows = await getClipsForProjectOwned(req.params.id, req.profile!.id);
    const serialized = await Promise.all(rows.map((c) => serializeClip(c)));
    res.json({ clips: serialized.filter(Boolean) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load clips.' });
  }
});

// Batch download all clips in a project as a streamed ZIP archive (fetched from Supabase Storage)
app.get('/api/projects/:id/download-all', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid project ID.' });
    return;
  }
  if (!assertSupabaseStorageReady(res)) return;

  const tempFiles: string[] = [];
  try {
    const project = await getProjectOwned(req.params.id, req.profile!.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const rows = await getClipsForProjectOwned(req.params.id, req.profile!.id);
    const available = rows.filter((r) => r.exportKey || r.storageKey);
    if (available.length === 0) {
      res.status(404).json({ error: 'No rendered clips available to download yet.' });
      return;
    }

    const zipEntries: Array<{ filePath: string; name: string }> = [];
    for (let idx = 0; idx < available.length; idx++) {
      const clip = available[idx];
      const key = clip.exportKey || clip.storageKey!;
      const tempPath = makeTempFilePath('.mp4');
      tempFiles.push(tempPath);
      await downloadSupabaseObjectToFile(key, tempPath);
      const cleanTitle = clip.title.replace(/[^\w\- ]+/g, '').trim() || `clip-${idx + 1}`;
      zipEntries.push({
        filePath: tempPath,
        name: `${String(idx + 1).padStart(2, '0')} - ${cleanTitle}.mp4`,
      });
    }

    const zipName = `${project.title.replace(/[^\w\- ]+/g, '').trim() || 'clips'}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

    const archive = createArchiver('zip', { zlib: { level: 5 } });
    archive.on('error', (archiveErr: Error) => {
      console.error('ZIP archive error:', archiveErr);
      if (!res.headersSent) res.status(500).end();
    });
    archive.pipe(res);

    for (const entry of zipEntries) {
      if (fs.existsSync(entry.filePath)) {
        archive.file(entry.filePath, { name: entry.name });
      }
    }

    await archive.finalize();
  } catch (error) {
    if (!res.headersSent) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'ZIP export failed.' });
    }
  } finally {
    for (const f of tempFiles) {
      safeDeleteAbsFile(f);
    }
  }
});

// Download SRT sidecar for a clip
app.get('/api/clips/:id/srt', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid clip ID.' });
    return;
  }
  const clip = await getClipOwned(req.params.id, req.profile!.id);
  if (!clip) {
    res.status(404).json({ error: 'Clip not found.' });
    return;
  }
  const srt = buildSrtContent(
    clip.transcriptSegment ?? [],
    Number(clip.startTime),
    Number(clip.endTime),
  );
  const safeName = clip.title.replace(/[^\w\- ]+/g, '').trim() || 'clip';
  res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}.srt"`);
  res.send(srt);
});

const updateClipSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  hookText: z.string().trim().max(240).optional(),
  startTime: z.number().min(0).optional(),
  endTime: z.number().positive().optional(),
  aspectRatio: z.enum(['9:16', '16:9', '1:1']).optional(),
  cropXPercent: z.number().min(0).max(100).optional(),
  cropYPercent: z.number().min(0).max(100).optional(),
  exportResolution: z.enum(['720p', '1080p', '4k']).optional(),
  captionStyle: z
    .object({
      preset: z.enum(['bold_impact', 'clean_subtitle', 'kinetic_highlight', 'studio_minimal']),
      fontFamily: z.string().min(1).max(60),
      fontSize: z.number().min(12).max(48),
      textColor: z.string().regex(/^#[0-9a-fA-F]{3,6}$/),
      highlightColor: z.string().regex(/^#[0-9a-fA-F]{3,6}$/),
      backgroundColor: z.string().regex(/^#[0-9a-fA-F]{3,6}$/),
      backgroundOpacity: z.number().min(0).max(1),
      positionY: z.number().min(10).max(94),
      uppercase: z.boolean(),
      showBackground: z.boolean(),
      animated: z.boolean(),
    })
    .optional(),
  transcriptSegment: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        start: z.number().min(0),
        end: z.number().min(0),
        text: z.string().max(400),
      }),
    )
    .optional(),
});

app.put('/api/clips/:id', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid clip ID.' });
    return;
  }
  const parsed = updateClipSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid clip settings.' });
    return;
  }
  try {
    const existing = await getClipOwned(req.params.id, req.profile!.id);
    if (!existing) {
      res.status(404).json({ error: 'Clip not found.' });
      return;
    }

    const startTime = parsed.data.startTime ?? Number(existing.startTime);
    const endTime = parsed.data.endTime ?? Number(existing.endTime);
    if (endTime <= startTime + 0.5) {
      res.status(400).json({ error: 'Clip end time must be at least 0.5s after start time.' });
      return;
    }

    const updated = await updateClipOwned(req.params.id, req.profile!.id, {
      title: parsed.data.title,
      hookText: parsed.data.hookText,
      startTime,
      endTime,
      aspectRatio: parsed.data.aspectRatio as AspectRatio | undefined,
      cropXPercent: parsed.data.cropXPercent,
      cropYPercent: parsed.data.cropYPercent,
      exportResolution: parsed.data.exportResolution as ExportResolution | undefined,
      captionStyle: parsed.data.captionStyle as CaptionStyle | undefined,
      transcriptSegment: parsed.data.transcriptSegment as TranscriptSegment[] | undefined,
    });

    res.json({ clip: await serializeClip(updated) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to save clip.' });
  }
});

// Real FFmpeg export with burned-in ASS captions, uploaded directly to Supabase Storage
app.post('/api/clips/:id/export', requireAuth, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid clip ID.' });
    return;
  }
  if (!assertSupabaseStorageReady(res)) return;

  const clip = await getClipOwned(req.params.id, req.profile!.id);
  if (!clip) {
    res.status(404).json({ error: 'Clip not found.' });
    return;
  }

  const detail = await getProjectDetailOwned(clip.projectId, req.profile!.id);
  if (!detail || !detail.video) {
    res.status(404).json({ error: 'Source video missing for this clip.' });
    return;
  }

  const burnCaptions = req.body?.burnCaptions !== false;
  const requestedResolution: ExportResolution =
    req.body?.resolution === '4k' || req.body?.resolution === '1080p' || req.body?.resolution === '720p'
      ? req.body.resolution
      : clip.exportResolution;

  const account = await getAccountBundle(req.profile!.id);
  const maxAllowed = account.subscription?.maxExportResolution ?? '720p';
  const order: ExportResolution[] = ['720p', '1080p', '4k'];
  const effectiveResolution =
    order.indexOf(requestedResolution) > order.indexOf(maxAllowed) ? maxAllowed : requestedResolution;

  const targetDims =
    clip.aspectRatio === '9:16'
      ? effectiveResolution === '4k'
        ? { width: 1440, height: 2560 }
        : effectiveResolution === '1080p'
          ? { width: 1080, height: 1920 }
          : { width: 720, height: 1280 }
      : clip.aspectRatio === '1:1'
        ? effectiveResolution === '4k'
          ? { width: 1440, height: 1440 }
          : effectiveResolution === '1080p'
            ? { width: 1080, height: 1080 }
            : { width: 720, height: 720 }
        : effectiveResolution === '4k'
          ? { width: 2560, height: 1440 }
          : effectiveResolution === '1080p'
            ? { width: 1920, height: 1080 }
            : { width: 1280, height: 720 };

  const sourceExt = path.extname(detail.video.originalFilename).toLowerCase() || '.mp4';
  const tempSourcePath = makeTempFilePath(sourceExt);
  const exportAbsPath = makeTempFilePath('.mp4');
  const assAbsPath = makeTempFilePath('.ass');
  const exportFilename = `${crypto.randomUUID()}.mp4`;
  const exportStorageKey = buildStorageKey(
    req.profile!.id,
    clip.projectId,
    'exports',
    exportFilename,
  );
  let uploadedExportKey: string | null = null;

  try {
    await updateClipOwned(clip.id, req.profile!.id, { status: 'rendering' });

    await downloadSupabaseObjectToFile(detail.video.storageKey, tempSourcePath);

    if (burnCaptions && (clip.transcriptSegment ?? []).length > 0) {
      writeAssSubtitleFile({
        outPath: assAbsPath,
        segments: clip.transcriptSegment ?? [],
        clipStartTime: Number(clip.startTime),
        clipEndTime: Number(clip.endTime),
        style: clip.captionStyle ?? DEFAULT_CAPTION_STYLE,
        width: targetDims.width,
        height: targetDims.height,
      });
    }

    await renderClipWithFfmpeg({
      sourcePath: tempSourcePath,
      outPath: exportAbsPath,
      startTime: Number(clip.startTime),
      endTime: Number(clip.endTime),
      sourceWidth: detail.video.width,
      sourceHeight: detail.video.height,
      aspectRatio: clip.aspectRatio,
      cropXPercent: Number(clip.cropXPercent),
      cropYPercent: Number(clip.cropYPercent),
      resolution: effectiveResolution,
      assSubtitlePath: burnCaptions && fs.existsSync(assAbsPath) ? assAbsPath : undefined,
    });

    await uploadFileToSupabase(exportStorageKey, exportAbsPath, 'video/mp4');
    uploadedExportKey = exportStorageKey;

    const oldExportKey = clip.exportKey;
    const updated = await updateClipOwned(clip.id, req.profile!.id, {
      exportKey: exportStorageKey,
      exportResolution: effectiveResolution,
      status: 'ready',
    });
    if (oldExportKey && oldExportKey !== exportStorageKey) {
      await deleteSupabaseFiles([oldExportKey]);
    }

    const downloadName = `${clip.title.replace(/[^\w\- ]+/g, '').trim() || 'clip'}-${effectiveResolution}.mp4`;
    const downloadUrl = await createSignedMediaUrl(exportStorageKey, {
      downloadName,
      ttlSeconds: 3600,
    });

    res.json({
      clip: await serializeClip(updated),
      downloadUrl,
      resolutionUsed: effectiveResolution,
      resolutionCapped: effectiveResolution !== requestedResolution,
    });
  } catch (error) {
    if (uploadedExportKey) {
      await deleteSupabaseFiles([uploadedExportKey]);
    }
    await updateClipOwned(clip.id, req.profile!.id, { status: 'failed' });
    res.status(500).json({
      error: error instanceof Error ? error.message : 'FFmpeg export failed.',
    });
  } finally {
    safeDeleteAbsFile(tempSourcePath);
    safeDeleteAbsFile(exportAbsPath);
    safeDeleteAbsFile(assAbsPath);
  }
});

// Admin endpoints (RBAC protected)
app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
  try {
    const overview = await getAdminOverview();
    res.json(overview);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load admin overview.' });
  }
});

app.patch('/api/admin/users/:id/credits', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }
  const schema = z.object({
    delta: z.number().int().min(-1000).max(5000),
    reason: z.string().trim().min(2).max(160),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid credit adjustment and reason.' });
    return;
  }
  try {
    const updated = await adminAdjustUserCredits(req.params.id, parsed.data.delta, parsed.data.reason);
    if (!updated) {
      res.status(404).json({ error: 'User credit record not found.' });
      return;
    }
    res.json({ credits: updated });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to adjust credits.' });
  }
});

app.patch('/api/admin/users/:id/role', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }
  const schema = z.object({ role: z.enum(['user', 'admin']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Role must be user or admin.' });
    return;
  }
  try {
    const updated = await adminUpdateUserRole(req.params.id, parsed.data.role);
    if (!updated) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.json({ user: updated });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to update role.' });
  }
});

// Consistent JSON 404 & error handlers strictly for /api/* so clients never receive HTML error pages
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (req.path.startsWith('/api')) {
    console.error('Unhandled API error:', req.method, req.path, err);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message || 'Internal server error.' });
    }
    return;
  }
  next(err);
});

export default app;
