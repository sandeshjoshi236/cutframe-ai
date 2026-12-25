import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Ephemeral local scratch space used strictly during chunk assembly, FFmpeg processing, and ZIP streaming.
// All permanent media is stored inside the private Supabase Storage bucket.
export const SCRATCH_ROOT = path.resolve(os.tmpdir(), 'cutframe-scratch');
export const CHUNKS_DIR = path.join(SCRATCH_ROOT, 'chunks');
export const TMP_DIR = path.join(SCRATCH_ROOT, 'tmp');

const REQUIRED_ENV_VARS = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SECRET_KEY',
  'SUPABASE_BUCKET',
] as const;

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

export function ensureScratchDirs(): void {
  fs.mkdirSync(SCRATCH_ROOT, { recursive: true });
  fs.mkdirSync(CHUNKS_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

export function getMissingSupabaseVars(): string[] {
  return REQUIRED_ENV_VARS.filter((name) => {
    const val = process.env[name]?.trim();
    return !val;
  });
}

export function isSupabaseStorageConfigured(): boolean {
  return getMissingSupabaseVars().length === 0;
}

export function getSupabaseBucket(): string {
  const bucket = process.env['SUPABASE_BUCKET']?.trim();
  if (!bucket) {
    throw new Error(
      'SUPABASE_BUCKET is not configured. Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, and SUPABASE_BUCKET in Settings > Secrets.',
    );
  }
  return bucket;
}

function getSupabaseConfig(): { url: string; secretKey: string; bucket: string } {
  const missing = getMissingSupabaseVars();
  if (missing.length > 0) {
    throw new Error(
      `Supabase Storage is not configured. Missing environment variable(s): ${missing.join(', ')}.`,
    );
  }
  const url = process.env['SUPABASE_URL']!.trim().replace(/\/+$/, '');
  const secretKey = process.env['SUPABASE_SECRET_KEY']!.trim();
  const bucket = process.env['SUPABASE_BUCKET']!.trim();

  if (!url.startsWith('https://') && !url.startsWith('http://')) {
    throw new Error('SUPABASE_URL must be a valid http(s) URL.');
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

  // Small files use the official SDK directly; large videos stream via authenticated PUT so RAM stays flat.
  if (stat.size <= 24 * 1024 * 1024) {
    const supabase = getSupabaseAdmin();
    const buffer = await fs.promises.readFile(localFilePath);
    const { error } = await supabase.storage.from(bucket).upload(cleanKey, buffer, {
      contentType,
      upsert: true,
    });
    if (error) {
      throw new Error(`Supabase Storage upload failed: ${error.message}`);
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
      `Supabase Storage upload failed (${response.status}): ${errText || response.statusText}`,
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
