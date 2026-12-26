import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';

export const MAX_IMPORT_DURATION_SEC = 120 * 60; // 2 hours
const MAX_REDIRECTS = 5;
const INSPECT_TIMEOUT_MS = 12_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
const DOWNLOAD_TOTAL_TIMEOUT_MS = 5 * 60_000;

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);

const RESTRICTED_PLATFORMS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /(^|\.)instagram\.com$/i, name: 'Instagram' },
  { pattern: /(^|\.)tiktok\.com$/i, name: 'TikTok' },
  { pattern: /(^|\.)facebook\.com$|(^|\.)fb\.watch$/i, name: 'Facebook' },
  { pattern: /(^|\.)twitter\.com$|(^|\.)x\.com$/i, name: 'X (Twitter)' },
  { pattern: /(^|\.)twitch\.tv$/i, name: 'Twitch' },
  { pattern: /(^|\.)netflix\.com$/i, name: 'Netflix' },
  { pattern: /(^|\.)vimeo\.com$/i, name: 'Vimeo' },
  { pattern: /(^|\.)reddit\.com$|(^|\.)v\.redd\.it$/i, name: 'Reddit' },
  { pattern: /(^|\.)dailymotion\.com$/i, name: 'Dailymotion' },
  { pattern: /(^|\.)linkedin\.com$/i, name: 'LinkedIn' },
];

export type UrlSourceType = 'direct' | 'youtube' | 'restricted' | 'unsupported';

export interface UrlInspectResult {
  sourceType: UrlSourceType;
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

export function isYouTubeApiConfigured(): boolean {
  return Boolean(process.env['YOUTUBE_API_KEY']?.trim());
}

export interface DownloadResult {
  finalUrl: string;
  contentType: string;
  sizeBytes: number;
  filename: string;
  ext: string;
}

interface ValidatedTarget {
  url: URL;
  pinnedIp: string;
  family: 4 | 6;
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return -1;
  }
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inIpv4Cidr(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (ipInt < 0 || baseInt < 0) return true;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  if (ipInt < 0) return true;
  return (
    inIpv4Cidr(ipInt, '0.0.0.0', 8) || // Unspecified
    inIpv4Cidr(ipInt, '10.0.0.0', 8) || // RFC 1918
    inIpv4Cidr(ipInt, '100.64.0.0', 10) || // Carrier-grade NAT
    inIpv4Cidr(ipInt, '127.0.0.0', 8) || // Loopback
    inIpv4Cidr(ipInt, '169.254.0.0', 16) || // Link-local / cloud metadata
    inIpv4Cidr(ipInt, '172.16.0.0', 12) || // RFC 1918
    inIpv4Cidr(ipInt, '192.0.0.0', 24) || // IETF protocol
    inIpv4Cidr(ipInt, '192.0.2.0', 24) || // TEST-NET-1
    inIpv4Cidr(ipInt, '192.168.0.0', 16) || // RFC 1918
    inIpv4Cidr(ipInt, '198.18.0.0', 15) || // Benchmarking
    inIpv4Cidr(ipInt, '198.51.100.0', 24) || // TEST-NET-2
    inIpv4Cidr(ipInt, '203.0.113.0', 24) || // TEST-NET-3
    inIpv4Cidr(ipInt, '224.0.0.0', 4) || // Multicast
    inIpv4Cidr(ipInt, '240.0.0.0', 4) // Reserved
  );
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 addresses: ::ffff:a.b.c.d
    const v4MappedMatch = ip.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (v4MappedMatch) {
      return isPrivateOrReservedIpv4(v4MappedMatch[1]);
    }
    // Hex IPv4-mapped IPv6 addresses: ::ffff:xxxx:xxxx
    const v4HexMatch = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (v4HexMatch) {
      const hi = parseInt(v4HexMatch[1], 16);
      const lo = parseInt(v4HexMatch[2], 16);
      const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateOrReservedIpv4(dotted);
    }
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export function parseSafeHttpUrl(rawUrl: string): URL {
  let trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error('Please enter a valid video URL.');
  }
  // Auto-prepend https:// when users paste bare domains like youtube.com/watch?v=... or youtu.be/...
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^localhost:/i.test(trimmed)) {
      throw new Error('Only http:// and https:// video links are allowed.');
    }
    trimmed = `https://${trimmed}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format. Example: https://example.com/video.mp4 or https://youtu.be/VIDEO_ID.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// video links are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Links containing embedded credentials are not allowed.');
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error('Only standard web ports (80 and 443) are allowed.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata'
  ) {
    throw new Error('Private or internal network addresses cannot be imported.');
  }
  return parsed;
}

async function validateRemoteTarget(rawUrl: string): Promise<ValidatedTarget> {
  const url = parseSafeHttpUrl(rawUrl);
  const cleanHost = url.hostname.replace(/^\[|\]$/g, '');

  if (net.isIP(cleanHost) > 0) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new Error('Private, loopback, or reserved IP addresses cannot be imported.');
    }
    return {
      url,
      pinnedIp: cleanHost,
      family: net.isIP(cleanHost) === 6 ? 6 : 4,
    };
  }

  let addresses: dns.LookupAddress[];
  try {
    addresses = await dns.promises.lookup(cleanHost, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve domain "${cleanHost}". Please check the URL.`);
  }

  if (!addresses || addresses.length === 0) {
    throw new Error(`Domain "${cleanHost}" did not resolve to a public address.`);
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('This URL resolves to a restricted private or internal network address.');
    }
  }

  return {
    url,
    pinnedIp: addresses[0].address,
    family: addresses[0].family === 6 ? 6 : 4,
  };
}

function pinnedRequestOnce(
  target: ValidatedTarget,
  options: {
    method: 'GET' | 'HEAD';
    headers?: Record<string, string>;
    timeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const req = lib.request(
      {
        protocol: target.url.protocol,
        hostname: target.url.hostname,
        port: target.url.port ? Number(target.url.port) : isHttps ? 443 : 80,
        path: `${target.url.pathname}${target.url.search}`,
        method: options.method,
        headers: {
          'User-Agent': 'CutframeBot/1.0 (+authorized-media-import)',
          Accept: '*/*',
          ...options.headers,
        },
        // Pin DNS resolution to the pre-validated IP to prevent DNS rebinding
        lookup: (_hostname, opts, cb) => {
          if (opts && typeof opts === 'object' && opts.all) {
            cb(null, [{ address: target.pinnedIp, family: target.family }]);
          } else {
            cb(null, target.pinnedIp, target.family);
          }
        },
        ...(isHttps ? { servername: target.url.hostname } : {}),
        signal: options.signal,
      },
      (res) => resolve(res),
    );

    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new Error('The remote server took too long to respond.'));
    });

    req.on('error', (err) => reject(err));
    req.end();
  });
}

async function fetchWithValidatedRedirects(
  rawUrl: string,
  options: {
    method: 'GET' | 'HEAD';
    headers?: Record<string, string>;
    timeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<{ res: http.IncomingMessage; finalUrl: string }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = await validateRemoteTarget(currentUrl);
    const res = await pinnedRequestOnce(target, options);
    const status = res.statusCode ?? 0;

    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.resume();
      if (hop === MAX_REDIRECTS) {
        throw new Error('Too many redirects while following this video URL.');
      }
      currentUrl = new URL(res.headers.location, target.url).toString();
      continue;
    }

    return { res, finalUrl: target.url.toString() };
  }
  throw new Error('Could not follow redirects for this URL.');
}

function readStreamText(res: http.IncomingMessage, maxBytes = 256 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    res.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        res.destroy(new Error('Response body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
  });
}

export function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === 'youtu.be') {
    const candidate = url.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
    return /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
  }
  if (
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host === 'www.youtube-nocookie.com'
  ) {
    if (url.pathname === '/watch' || url.pathname === '/watch/') {
      const v = url.searchParams.get('v') ?? '';
      return /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
    }
    const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})(?:\/|$)/);
    if (match) return match[1];
  }
  return null;
}

function getRestrictedPlatformName(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  for (const item of RESTRICTED_PLATFORMS) {
    if (item.pattern.test(host)) {
      return item.name;
    }
  }
  return null;
}

function sanitizeThumbnailUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 1000);
    }
  } catch {
    return null;
  }
  return null;
}

function parseIsoDurationToSeconds(iso: string): number | null {
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return null;
  const h = Number(match[1] ?? 0);
  const m = Number(match[2] ?? 0);
  const s = Number(match[3] ?? 0);
  const total = h * 3600 + m * 60 + s;
  return total > 0 ? total : null;
}

function extFromContentTypeOrUrl(contentType: string, urlStr: string): string {
  const lowerCt = contentType.toLowerCase().split(';')[0].trim();
  const map: Record<string, string> = {
    'video/mp4': '.mp4',
    'video/mp4v-es': '.mp4',
    'video/quicktime': '.mov',
    'video/webm': '.webm',
    'video/x-matroska': '.mkv',
    'video/matroska': '.mkv',
    'video/x-m4v': '.m4v',
    'video/m4v': '.m4v',
    'video/mpeg': '.mp4',
  };
  if (map[lowerCt]) return map[lowerCt];
  try {
    const parsed = new URL(urlStr);
    const ext = path.extname(parsed.pathname).toLowerCase();
    if (VIDEO_EXTENSIONS.has(ext)) return ext;
  } catch {
    // ignore
  }
  return '.mp4';
}

function deriveFilename(urlStr: string, contentDisposition?: string | string[], fallbackExt = '.mp4'): string {
  const cdHeader = Array.isArray(contentDisposition) ? contentDisposition[0] : contentDisposition;
  if (cdHeader) {
    const utf8Match = cdHeader.match(/filename\*=UTF-8''([^;\r\n]+)/i);
    if (utf8Match?.[1]) {
      try {
        const decoded = path.basename(decodeURIComponent(utf8Match[1])).trim();
        if (decoded) return decoded.slice(0, 160);
      } catch {
        // ignore invalid percent encoding
      }
    }
    const plainMatch = cdHeader.match(/filename="?([^";\r\n]+)"?/i);
    if (plainMatch?.[1]) {
      const cleaned = path.basename(plainMatch[1].trim());
      if (cleaned) return cleaned.slice(0, 160);
    }
  }
  try {
    const parsed = new URL(urlStr);
    const base = path.basename(decodeURIComponent(parsed.pathname)).trim();
    if (base && base.includes('.')) return base.slice(0, 160);
    if (base) return `${base.slice(0, 120)}${fallbackExt}`;
  } catch {
    // ignore
  }
  return `imported-video${fallbackExt}`;
}

function deriveTitleFromFilename(filename: string): string {
  const stripped = filename.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return (stripped || 'Imported Video').slice(0, 120);
}

function isAllowedVideoResponse(contentType: string, urlStr: string): boolean {
  const lowerCt = contentType.toLowerCase().split(';')[0].trim();
  if (lowerCt.startsWith('video/')) return true;
  if (lowerCt === 'application/octet-stream' || !lowerCt) {
    try {
      const parsed = new URL(urlStr);
      const ext = path.extname(parsed.pathname).toLowerCase();
      return VIDEO_EXTENSIONS.has(ext);
    } catch {
      return false;
    }
  }
  return false;
}

function describeNonVideoContentType(contentType: string): string {
  const lower = contentType.toLowerCase().split(';')[0].trim();
  if (lower === 'text/html' || lower === 'application/xhtml+xml') {
    return 'This link returned a web page instead of a direct video file. Paste a direct MP4, MOV, WebM, MKV, or M4V URL, or upload your video file directly.';
  }
  if (lower === 'application/json' || lower.startsWith('text/')) {
    return `This link returned "${lower}" instead of a video file.`;
  }
  return `Unsupported media type "${lower || 'unknown'}". Direct video links must serve MP4, MOV, WebM, MKV, or M4V content.`;
}

async function fetchYouTubeMetadata(videoId: string, canonicalUrl: string): Promise<UrlInspectResult> {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
    `https://www.youtube.com/watch?v=${videoId}`,
  )}&format=json`;

  let title = `YouTube Video (${videoId})`;
  let author: string | undefined;
  let thumbnailUrl: string | null = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let durationSec: number | null = null;
  let lookupWarning: string | undefined;

  let oembedStatus = 0;
  try {
    const { res } = await fetchWithValidatedRedirects(oembedUrl, {
      method: 'GET',
      timeoutMs: INSPECT_TIMEOUT_MS,
    });
    oembedStatus = res.statusCode ?? 0;
    if (oembedStatus >= 200 && oembedStatus < 300) {
      const text = await readStreamText(res);
      const data = JSON.parse(text) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      if (data.title) title = String(data.title).slice(0, 120);
      if (data.author_name) author = String(data.author_name).slice(0, 80);
      const safeThumb = sanitizeThumbnailUrl(data.thumbnail_url);
      if (safeThumb) thumbnailUrl = safeThumb;
    } else {
      res.resume();
      if (oembedStatus === 404) {
        lookupWarning =
          'This YouTube video could not be found (it may be private, unlisted, or deleted).';
      } else if (oembedStatus === 401 || oembedStatus === 403) {
        lookupWarning =
          'This YouTube video restricts external embedding or preview access.';
      }
    }
  } catch {
    // Non-fatal: still return honest YouTube policy message below
  }

  // Optional enrichment strictly when YOUTUBE_API_KEY is configured in the environment
  const ytApiKey = process.env['YOUTUBE_API_KEY']?.trim();
  let youtubeApiConfigured = Boolean(ytApiKey);
  let metadataNote: string | undefined;

  if (ytApiKey) {
    try {
      const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${encodeURIComponent(
        videoId,
      )}&key=${encodeURIComponent(ytApiKey)}`;
      const { res } = await fetchWithValidatedRedirects(apiUrl, {
        method: 'GET',
        timeoutMs: INSPECT_TIMEOUT_MS,
      });
      if ((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300) {
        const text = await readStreamText(res);
        const data = JSON.parse(text) as {
          items?: Array<{
            snippet?: { title?: string; channelTitle?: string };
            contentDetails?: { duration?: string };
          }>;
        };
        const item = data.items?.[0];
        if (item?.snippet?.title) title = item.snippet.title.slice(0, 120);
        if (item?.snippet?.channelTitle) author = item.snippet.channelTitle.slice(0, 80);
        if (item?.contentDetails?.duration) {
          durationSec = parseIsoDurationToSeconds(item.contentDetails.duration);
        }
      } else {
        res.resume();
        metadataNote =
          'Extended YouTube Data API metadata could not be loaded. Check that YOUTUBE_API_KEY is valid and has YouTube Data API v3 enabled.';
      }
    } catch {
      metadataNote =
        'Extended YouTube Data API metadata is temporarily unavailable. Basic preview metadata was loaded via YouTube oEmbed.';
    }
  } else {
    youtubeApiConfigured = false;
    metadataNote =
      'Extended YouTube Data API features (such as video duration) are disabled until YOUTUBE_API_KEY is configured.';
  }

  const baseReason =
    'Metadata preview loaded — the video file has NOT been downloaded. YouTube’s terms do not permit automated server-side downloads from public URLs. To clip your own video, download the MP4 from YouTube Studio and use Upload Video, or paste a direct authorized MP4/MOV/WebM/MKV/M4V link.';

  return {
    sourceType: 'youtube',
    normalizedUrl: canonicalUrl,
    canImport: false,
    reason: lookupWarning ? `${lookupWarning} ${baseReason}` : baseReason,
    providerLabel: 'YouTube (Metadata preview only)',
    title,
    author,
    thumbnailUrl,
    durationSec,
    videoId,
    embedUrl:
      oembedStatus === 401 || oembedStatus === 403 || oembedStatus === 404
        ? undefined
        : `https://www.youtube-nocookie.com/embed/${videoId}`,
    youtubeApiConfigured,
    metadataNote,
  };
}

/**
 * Validates an untrusted URL safely (SSRF-protected) and returns preview metadata plus whether direct import is supported.
 */
export async function inspectVideoUrl(
  rawUrl: string,
  maxUploadBytes: number,
): Promise<UrlInspectResult> {
  const parsed = parseSafeHttpUrl(rawUrl);

  // 1. YouTube official metadata check (no unauthorized scraping/downloading)
  const ytId = extractYouTubeVideoId(parsed);
  if (ytId) {
    return fetchYouTubeMetadata(ytId, `https://www.youtube.com/watch?v=${ytId}`);
  }

  // 2. Known platforms with login/DRM/download restrictions
  const restrictedName = getRestrictedPlatformName(parsed);
  const pathExt = path.extname(parsed.pathname).toLowerCase();
  if (restrictedName && !VIDEO_EXTENSIONS.has(pathExt)) {
    return {
      sourceType: 'restricted',
      normalizedUrl: parsed.toString(),
      canImport: false,
      providerLabel: restrictedName,
      title: `${restrictedName} video link`,
      reason: `${restrictedName} restricts direct automated downloads and may require login or DRM. Export or download your own MP4/MOV/WebM file and upload it via the Upload Video tab, or use a direct public video file URL.`,
    };
  }

  // 3. Direct public video URL validation via SSRF-safe HEAD (fallback to 1-byte ranged GET)
  let res: http.IncomingMessage;
  let finalUrl: string;
  try {
    const headAttempt = await fetchWithValidatedRedirects(parsed.toString(), {
      method: 'HEAD',
      timeoutMs: INSPECT_TIMEOUT_MS,
    });
    res = headAttempt.res;
    finalUrl = headAttempt.finalUrl;

    const status = res.statusCode ?? 0;
    if (status === 405 || status === 403 || status === 400 || status === 501) {
      res.resume();
      const rangeAttempt = await fetchWithValidatedRedirects(parsed.toString(), {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        timeoutMs: INSPECT_TIMEOUT_MS,
      });
      res = rangeAttempt.res;
      finalUrl = rangeAttempt.finalUrl;
    }
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : 'Could not reach this video URL.');
  }

  const status = res.statusCode ?? 0;
  const contentType = String(res.headers['content-type'] || '');
  const contentRange = String(res.headers['content-range'] || '');
  const contentLengthRaw = String(res.headers['content-length'] || '');
  const contentDisposition = res.headers['content-disposition'];
  res.destroy();

  if (status === 401 || status === 403) {
    return {
      sourceType: 'unsupported',
      normalizedUrl: finalUrl,
      canImport: false,
      providerLabel: parsed.hostname,
      title: deriveTitleFromFilename(deriveFilename(finalUrl, contentDisposition)),
      reason:
        'This video link is private or access-restricted (HTTP ' +
        status +
        '). Cutframe cannot bypass logins or private permissions.',
    };
  }
  if (status < 200 || status >= 400) {
    return {
      sourceType: 'unsupported',
      normalizedUrl: finalUrl,
      canImport: false,
      providerLabel: parsed.hostname,
      title: deriveTitleFromFilename(deriveFilename(finalUrl, contentDisposition)),
      reason: `The remote server returned HTTP ${status}. Please confirm the link is active and publicly accessible.`,
    };
  }

  if (!isAllowedVideoResponse(contentType, finalUrl)) {
    return {
      sourceType: 'unsupported',
      normalizedUrl: finalUrl,
      canImport: false,
      providerLabel: parsed.hostname,
      title: parsed.hostname,
      reason: describeNonVideoContentType(contentType),
    };
  }

  // Determine total size from Content-Range (for 206 responses) or Content-Length
  let sizeBytes: number | null = null;
  const rangeTotalMatch = contentRange.match(/\/(\d+)$/);
  if (rangeTotalMatch) {
    sizeBytes = Number(rangeTotalMatch[1]);
  } else if (contentLengthRaw && /^\d+$/.test(contentLengthRaw)) {
    const parsedLen = Number(contentLengthRaw);
    if (status !== 206 && parsedLen > 0) {
      sizeBytes = parsedLen;
    }
  }

  if (sizeBytes !== null && sizeBytes > maxUploadBytes) {
    const maxMb = Math.round(maxUploadBytes / (1024 * 1024));
    const fileMb = (sizeBytes / (1024 * 1024)).toFixed(1);
    return {
      sourceType: 'direct',
      normalizedUrl: finalUrl,
      canImport: false,
      providerLabel: 'Direct Video Link',
      title: deriveTitleFromFilename(deriveFilename(finalUrl, contentDisposition)),
      sizeBytes,
      mimeType: contentType.split(';')[0].trim() || 'video/mp4',
      reason: `This video is ${fileMb} MB, which exceeds your current plan limit of ${maxMb} MB.`,
    };
  }

  const ext = extFromContentTypeOrUrl(contentType, finalUrl);
  const filename = deriveFilename(finalUrl, contentDisposition, ext);
  return {
    sourceType: 'direct',
    normalizedUrl: finalUrl,
    canImport: true,
    providerLabel: 'Direct Video Link',
    title: deriveTitleFromFilename(filename),
    sizeBytes,
    mimeType: contentType.split(';')[0].trim() || 'video/mp4',
    filename,
  };
}

/**
 * Streams a validated, authorized direct public video URL directly to a scratch file with strict SSRF, size, and timeout enforcement.
 */
export async function downloadAuthorizedVideoToFile(
  rawUrl: string,
  destPath: string,
  options: {
    maxBytes: number;
    signal?: AbortSignal;
    onProgress?: (downloadedBytes: number, totalBytes: number | null) => void;
  },
): Promise<DownloadResult> {
  const parsed = parseSafeHttpUrl(rawUrl);
  if (extractYouTubeVideoId(parsed)) {
    throw new Error(
      'YouTube does not permit automated server-side downloads from public URLs. Download your own video from YouTube Studio and upload it using the Upload Video tab.',
    );
  }
  const restrictedName = getRestrictedPlatformName(parsed);
  if (restrictedName && !VIDEO_EXTENSIONS.has(path.extname(parsed.pathname).toLowerCase())) {
    throw new Error(
      `${restrictedName} restricts direct automated downloads. Export your own video file and use Upload Video instead.`,
    );
  }

  const totalTimer = new AbortController();
  const timerId = setTimeout(() => totalTimer.abort(), DOWNLOAD_TOTAL_TIMEOUT_MS);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, totalTimer.signal])
    : totalTimer.signal;

  try {
    const { res, finalUrl } = await fetchWithValidatedRedirects(parsed.toString(), {
      method: 'GET',
      timeoutMs: DOWNLOAD_IDLE_TIMEOUT_MS,
      signal: combinedSignal,
    });

    const status = res.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      res.destroy();
      if (status === 401 || status === 403) {
        throw new Error(`This video link is private or restricted (HTTP ${status}).`);
      }
      throw new Error(`Could not download video from this link (HTTP ${status}).`);
    }

    const contentType = String(res.headers['content-type'] || 'video/mp4')
      .split(';')[0]
      .trim();
    if (!isAllowedVideoResponse(contentType, finalUrl)) {
      res.destroy();
      throw new Error(describeNonVideoContentType(contentType));
    }

    const lenHeader = String(res.headers['content-length'] || '');
    const totalBytes = /^\d+$/.test(lenHeader) ? Number(lenHeader) : null;
    if (totalBytes !== null && totalBytes > options.maxBytes) {
      res.destroy();
      const maxMb = Math.round(options.maxBytes / (1024 * 1024));
      throw new Error(`Video exceeds your plan limit of ${maxMb} MB.`);
    }

    let downloadedBytes = 0;
    let lastEmit = 0;
    const out = fs.createWriteStream(destPath);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        res.destroy();
        out.destroy();
        reject(err);
      };

      res.on('data', (chunk: Buffer) => {
        downloadedBytes += chunk.length;
        if (downloadedBytes > options.maxBytes) {
          const maxMb = Math.round(options.maxBytes / (1024 * 1024));
          fail(new Error(`Download aborted: video exceeds your plan limit of ${maxMb} MB.`));
          return;
        }
        const now = Date.now();
        if (options.onProgress && now - lastEmit >= 180) {
          lastEmit = now;
          options.onProgress(downloadedBytes, totalBytes);
        }
        if (!out.write(chunk)) {
          res.pause();
          out.once('drain', () => res.resume());
        }
      });

      res.on('end', () => {
        if (settled) return;
        out.end(() => {
          if (settled) return;
          settled = true;
          options.onProgress?.(downloadedBytes, totalBytes ?? downloadedBytes);
          resolve();
        });
      });

      res.on('error', (err) => fail(err));
      out.on('error', (err) => fail(err));
      combinedSignal.addEventListener(
        'abort',
        () => fail(new Error(options.signal?.aborted ? 'Import cancelled.' : 'Import timed out.')),
        { once: true },
      );
    });

    if (downloadedBytes < 1024) {
      throw new Error('The downloaded file was empty or too small to be a valid video.');
    }

    const ext = extFromContentTypeOrUrl(contentType, finalUrl);
    const filename = deriveFilename(finalUrl, res.headers['content-disposition'], ext);
    return {
      finalUrl,
      contentType: contentType.startsWith('video/') ? contentType : 'video/mp4',
      sizeBytes: downloadedBytes,
      filename,
      ext,
    };
  } finally {
    clearTimeout(timerId);
  }
}
