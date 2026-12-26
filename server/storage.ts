import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Ephemeral local scratch space used strictly during FFmpeg processing, chunk assembly, and ZIP streaming.
// All permanent media is stored inside the private Supabase Storage bucket.
export const SCRATCH_ROOT = path.resolve(os.tmpdir(), 'cutframe-scratch');
export const CHUNKS_DIR = path.join(SCRATCH_ROOT, 'chunks');
export const TMP_DIR = path.join(SCRATCH_ROOT, 'tmp');

const REQUIRED_SERVER_ENV_VARS = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY'] as const;
const DEFAULT_BUCKET = 'videos';

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

const EXT_TO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.m4v': 'video/x-m4v',
};

export function resolveCanonicalVideoMimeType(filename: string, rawMimeType?: string | null): string {
  const cleanMime = (rawMimeType || '').split(';')[0].trim().toLowerCase();
  if (cleanMime.startsWith('video/')) {
    if (cleanMime === 'video/matroska') return 'video/x-matroska';
    return cleanMime;
  }
  const ext = path.extname(filename).toLowerCase();
  return EXT_TO_MIME[ext] ?? 'video/mp4';
}

export function ensureScratchDirs(): void {
  fs.mkdirSync(SCRATCH_ROOT, { recursive: true });
  fs.mkdirSync(CHUNKS_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

export function getMissingSupabaseVars(): string[] {
  return REQUIRED_SERVER_ENV_VARS.filter((name) => {
    const val = process.env[name]?.trim();
    return !val;
  });
}

export function isSupabaseStorageConfigured(): boolean {
  return getMissingSupabaseVars().length === 0;
}

export function getSupabaseBucket(): string {
  return process.env['SUPABASE_BUCKET']?.trim() || DEFAULT_BUCKET;
}

function getSupabaseConfig(): { url: string; secretKey: string; bucket: string } {
  const missing = getMissingSupabaseVars();
  if (missing.length > 0) {
    throw new Error(
      `Supabase Storage is not configured. Missing server environment variable(s): ${missing.join(', ')}.`,
    );
  }
  const url = process.env['SUPABASE_URL']!.trim().replace(/\/+$/, '');
  const secretKey = process.env['SUPABASE_SECRET_KEY']!.trim();
  const bucket = getSupabaseBucket();

  if (!url.startsWith('https://') && !url.startsWith('http://')) {
    throw new Error('SUPABASE_URL must be a valid http(s) URL (for example, https://<project-ref>.supabase.co).');
  }

  return { url, secretKey, bucket };
}

export function getSupabaseAdmin(): SupabaseClient {
  const { url, secretKey, bucket } = getSupabaseConfig();
  const sig = `${url}|${secretKey.slice(0, 8)}|${secretKey.length}|${bucket}`;
  if (!cachedClient || cachedSignature !== sig) {
    cachedClient = createClient(url, secretKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    cachedSignature = sig;
  }
  return cachedClient;
}

export function formatSupabaseErrorMessage(rawMessage: string, bucket: string, url?: string): string {
  const lower = rawMessage.toLowerCase();
  if (lower.includes('bucket not found') || lower.includes('no such bucket')) {
    return `Supabase Storage bucket "${bucket}" was not found. Create a private bucket named "${bucket}" in Supabase Storage.`;
  }
  if (lower.includes('invalid compact jws') || lower.includes('invalid api key') || lower.includes('unauthorized') || lower.includes('jwt')) {
    return 'Supabase Storage rejected SUPABASE_SECRET_KEY. Verify it is the server-side secret / service_role key for this Supabase project.';
  }
  if (lower.includes('row-level security') || lower.includes('not authorized') || lower.includes('permission')) {
    return `Supabase Storage denied access to bucket "${bucket}". Ensure SUPABASE_SECRET_KEY is your server-side service_role/secret key (not the publishable/anon key).`;
  }
  if (lower.includes('maximum allowed size') || lower.includes('payload too large') || lower.includes('entity too large')) {
    return `File exceeds the maximum upload size configured on your Supabase Storage bucket "${bucket}". Raise the bucket file size limit in Supabase Dashboard → Storage → ${bucket} → Settings.`;
  }
  if (lower.includes('fetch failed') || lower.includes('enotfound') || lower.includes('econnrefused')) {
    let host = 'Supabase';
    try {
      if (url) host = new URL(url).host;
    } catch {
      // ignore
    }
    return `Could not reach Supabase Storage at ${host}. Check SUPABASE_URL and network access.`;
  }
  return rawMessage;
}

export async function verifySupabaseBucketAccess(): Promise<{
  ok: boolean;
  bucket: string;
  isPublic?: boolean;
  fileSizeLimitBytes?: number | null;
  error?: string;
}> {
  const { url, bucket } = getSupabaseConfig();
  const supabase = getSupabaseAdmin();

  try {
    const { data, error } = await supabase.storage.getBucket(bucket);
    if (!error && data) {
      return {
        ok: true,
        bucket: data.name,
        isPublic: data.public,
        fileSizeLimitBytes: data.file_size_limit ?? null,
      };
    }

    // Some scoped Supabase keys allow object operations even when getBucket is restricted.
    const { error: listErr } = await supabase.storage.from(bucket).list('', { limit: 1 });
    if (!listErr) {
      return { ok: true, bucket };
    }

    const msg = error?.message || listErr.message || 'Unable to access Supabase Storage bucket.';
    return {
      ok: false,
      bucket,
      error: formatSupabaseErrorMessage(msg, bucket, url),
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Unable to reach Supabase Storage.';
    return {
      ok: false,
      bucket,
      error: formatSupabaseErrorMessage(raw, bucket, url),
    };
  }
}

export function sanitizeStorageKey(storageKey: string): string {
  const normalized = storageKey.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    throw new Error('Invalid storage key.');
  }
  return normalized;
}

export function buildStorageKey(
  profileId: string,
  projectId: string,
  folder: 'source' | 'clips' | 'exports' | 'thumbnails',
  filename: string,
): string {
  const safeName = path.basename(filename).replace(/[^\w.\-]+/g, '_');
  return sanitizeStorageKey(`users/${profileId}/projects/${projectId}/${folder}/${safeName}`);
}

export function makeSafeUploadId(): string {
  return crypto.randomUUID();
}

export function makeTempFilePath(ext: string): string {
  ensureScratchDirs();
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  return path.join(TMP_DIR, `${crypto.randomUUID()}${cleanExt}`);
}

export function safeDeleteAbsFile(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore temp cleanup errors
  }
}

export function safeRemoveDir(dirPath: string | null | undefined): void {
  if (!dirPath) return;
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {
    // ignore temp cleanup errors
  }
}

/**
 * Generates a short-lived signed upload URL so browsers upload videos directly to private Supabase Storage
 * without hitting serverless body-size limits (such as Vercel's 4.5 MB cap) or exposing secret keys.
 */
export async function createSignedUploadUrlForKey(storageKey: string): Promise<{
  signedUrl: string;
  token: string;
  path: string;
  bucket: string;
}> {
  const cleanKey = sanitizeStorageKey(storageKey);
  const { url, bucket } = getSupabaseConfig();
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUploadUrl(cleanKey, { upsert: true });

  if (error || !data?.signedUrl || !data?.token) {
    const rawMsg = error?.message || 'Supabase did not return a signed upload URL.';
    throw new Error(formatSupabaseErrorMessage(rawMsg, bucket, url));
  }

  return {
    signedUrl: data.signedUrl,
    token: data.token,
    path: data.path || cleanKey,
    bucket,
  };
}

/**
 * Verifies that an uploaded object actually exists inside the private Supabase Storage bucket
 * and returns its recorded byte size and MIME type when available.
 */
export async function verifySupabaseObjectExists(storageKey: string): Promise<{
  exists: boolean;
  sizeBytes?: number;
  contentType?: string;
}> {
  const cleanKey = sanitizeStorageKey(storageKey);
  const { bucket } = getSupabaseConfig();
  const supabase = getSupabaseAdmin();

  const dir = path.posix.dirname(cleanKey);
  const filename = path.posix.basename(cleanKey);
  const { data: items, error } = await supabase.storage
    .from(bucket)
    .list(dir === '.' ? '' : dir, { limit: 100, search: filename });

  if (!error && Array.isArray(items)) {
    const match = items.find((item) => item.name === filename);
    if (match) {
      const meta = match.metadata as { size?: number; mimetype?: string } | null | undefined;
      return {
        exists: true,
        sizeBytes: typeof meta?.size === 'number' ? meta.size : undefined,
        contentType: typeof meta?.mimetype === 'string' ? meta.mimetype : undefined,
      };
    }
  }

  // Fallback: verify directly via HEAD against a short-lived signed read URL
  const { data: signed, error: signErr } = await supabase.storage
    .from(bucket)
    .createSignedUrl(cleanKey, 60);
  if (signErr || !signed?.signedUrl) {
    return { exists: false };
  }

  try {
    const headRes = await fetch(signed.signedUrl, { method: 'HEAD' });
    if (!headRes.ok) {
      return { exists: false };
    }
    const len = headRes.headers.get('content-length');
    const ct = headRes.headers.get('content-type');
    return {
      exists: true,
      sizeBytes: len && /^\d+$/.test(len) ? Number(len) : undefined,
      contentType: ct ? ct.split(';')[0].trim() : undefined,
    };
  } catch {
    return { exists: false };
  }
}

/**
 * Streams a local file directly to the private Supabase Storage bucket without buffering large files in RAM.
 */
export async function uploadFileToSupabase(
  storageKey: string,
  localFilePath: string,
  contentType: string,
): Promise<string> {
  const cleanKey = sanitizeStorageKey(storageKey);
  const { url, secretKey, bucket } = getSupabaseConfig();
  const stat = fs.statSync(localFilePath);

  if (stat.size <= 24 * 1024 * 1024) {
    const supabase = getSupabaseAdmin();
    const buffer = await fs.promises.readFile(localFilePath);
    const { error } = await supabase.storage.from(bucket).upload(cleanKey, buffer, {
      contentType,
      upsert: true,
    });
    if (error) {
      throw new Error(formatSupabaseErrorMessage(`Supabase Storage upload failed: ${error.message}`, bucket, url));
    }
    return cleanKey;
  }

  const encodedKey = cleanKey
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const endpoint = `${url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedKey}`;

  const fileStream = Readable.toWeb(fs.createReadStream(localFilePath)) as ReadableStream<Uint8Array>;
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      apikey: secretKey,
      'Content-Type': contentType,
      'Content-Length': String(stat.size),
      'x-upsert': 'true',
    },
    body: fileStream,
    duplex: 'half',
  };

  const response = await fetch(endpoint, init);
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      formatSupabaseErrorMessage(
        `Supabase Storage upload failed (${response.status}): ${errText || response.statusText}`,
        bucket,
        url,
      ),
    );
  }

  return cleanKey;
}

/**
 * Generates a real, time-limited signed URL for an object in the private Supabase Storage bucket.
 */
export async function createSignedMediaUrl(
  storageKey: string | null | undefined,
  options?: { downloadName?: string; ttlSeconds?: number },
): Promise<string | undefined> {
  if (!storageKey) return undefined;
  if (!isSupabaseStorageConfigured()) return undefined;

  try {
    const cleanKey = sanitizeStorageKey(storageKey);
    const bucket = getSupabaseBucket();
    const supabase = getSupabaseAdmin();
    const ttl = options?.ttlSeconds ?? 3600;
    const downloadOption = options?.downloadName
      ? { download: options.downloadName.replace(/[^\w.\- ]+/g, '_').slice(0, 120) }
      : undefined;

    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUrl(cleanKey, ttl, downloadOption);

    if (error || !data?.signedUrl) {
      console.error('Supabase createSignedUrl failed:', cleanKey, error);
      return undefined;
    }
    return data.signedUrl;
  } catch (err) {
    console.error('Supabase signed URL error:', storageKey, err);
    return undefined;
  }
}

/**
 * Streams an object from private Supabase Storage directly to a local temp file for FFmpeg or ZIP creation.
 */
export async function downloadSupabaseObjectToFile(
  storageKey: string,
  localDestPath: string,
): Promise<void> {
  const cleanKey = sanitizeStorageKey(storageKey);
  const bucket = getSupabaseBucket();
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(cleanKey, 300);
  if (error || !data?.signedUrl) {
    throw new Error(`Could not access stored file in Supabase Storage: ${error?.message || 'Not found'}`);
  }

  const response = await fetch(data.signedUrl);
  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download file from Supabase Storage (${response.status}): ${response.statusText}`,
    );
  }

  const nodeReadable = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
  await pipeline(nodeReadable, fs.createWriteStream(localDestPath));
}

/**
 * Removes one or more objects from the private Supabase Storage bucket.
 */
export async function deleteSupabaseFiles(
  storageKeys: Array<string | null | undefined>,
): Promise<void> {
  const cleanKeys = storageKeys
    .filter((k): k is string => Boolean(k && k.trim()))
    .map((k) => {
      try {
        return sanitizeStorageKey(k);
      } catch {
        return null;
      }
    })
    .filter((k): k is string => k !== null);

  if (cleanKeys.length === 0) return;
  if (!isSupabaseStorageConfigured()) {
    console.warn('Skipping Supabase Storage deletion: Supabase Storage is not configured.');
    return;
  }

  try {
    const bucket = getSupabaseBucket();
    const supabase = getSupabaseAdmin();
    const { error } = await supabase.storage.from(bucket).remove(cleanKeys);
    if (error) {
      console.warn('Supabase Storage remove warning:', error.message);
    }
  } catch (err) {
    console.warn('Could not delete files from Supabase Storage:', err);
  }
}
