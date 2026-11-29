import { spawn, type ChildProcess } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import ffmpegPath from 'ffmpeg-static';

export interface ServerAudioTrackInfo {
  index: number;
  codec: string;
  language: string;
  title: string;
  channels: string;
  isDefault: boolean;
}

export interface StreamProbeData {
  available: boolean;
  durationSec: number;
  videoCodec: string | null;
  is10Bit: boolean;
  audioTracks: ServerAudioTrackInfo[];
}

const MAX_PROBE_CACHE = 60;
const PROBE_TIMEOUT_MS = 12000;
const probeCache = new Map<string, StreamProbeData>();

function setProbeCache(key: string, value: StreamProbeData): void {
  if (probeCache.has(key)) {
    probeCache.delete(key);
  } else if (probeCache.size >= MAX_PROBE_CACHE) {
    const oldestKey = probeCache.keys().next().value;
    if (oldestKey !== undefined) {
      probeCache.delete(oldestKey);
    }
  }
  probeCache.set(key, value);
}

/**
 * Validates that a target URL is an HTTPS stream hosted on Alldebrid / debrid.it domains.
 */
export function validateTargetUrl(rawUrl: string | null | undefined): URL | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const isAllowed =
    host === 'debrid.it' ||
    host.endsWith('.debrid.it') ||
    host === 'alldebrid.com' ||
    host.endsWith('.alldebrid.com');

  return isAllowed ? parsed : null;
}

function extractChannels(details: string): string {
  const layoutMatch = details.match(/\b(7\.1(?:\([^)]*\))?|5\.1(?:\([^)]*\))?|stereo|mono|quad|2\.1)\b/i);
  if (layoutMatch) {
    return layoutMatch[1].replace(/\(side\)/i, '').trim();
  }
  const chMatch = details.match(/\b(\d+)\s*channels?\b/i);
  return chMatch ? `${chMatch[1]}ch` : '';
}

/**
 * Parses duration, primary video codec/bit-depth, and audio track list from FFmpeg stderr output.
 */
export function parseFfmpegProbeOutput(stderr: string): StreamProbeData {
  let durationSec = 0;
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    durationSec =
      Number(durMatch[1]) * 3600 +
      Number(durMatch[2]) * 60 +
      Number(durMatch[3]);
    if (!Number.isFinite(durationSec) || durationSec < 0) {
      durationSec = 0;
    }
  }

  let videoCodec: string | null = null;
  let is10Bit = false;
  const audioTracks: ServerAudioTrackInfo[] = [];
  let activeAudioTrack: ServerAudioTrackInfo | null = null;
  let activeSection: 'video' | 'audio' | 'other' = 'other';

  const streamRegex =
    /^\s*Stream #0:(\d+)(?:\(([a-zA-Z0-9_-]+)\))?:\s*(Video|Audio|Subtitle|Data):\s*([a-zA-Z0-9_]+)(.*)$/i;
  const titleRegex = /^\s*title\s*:\s*(.+)$/i;

  for (const line of stderr.split(/\r?\n/)) {
    const streamMatch = line.match(streamRegex);
    if (streamMatch) {
      const lang = (streamMatch[2] || '').trim().toLowerCase();
      const kind = streamMatch[3].toLowerCase();
      const codec = streamMatch[4].trim().toLowerCase();
      const details = streamMatch[5] || '';

      if (kind === 'video') {
        activeSection = 'video';
        activeAudioTrack = null;
        if (videoCodec === null) {
          videoCodec = codec;
          is10Bit = /10le|10be|\bp10\b/i.test(details);
        }
      } else if (kind === 'audio') {
        activeSection = 'audio';
        const track: ServerAudioTrackInfo = {
          index: audioTracks.length,
          codec,
          language: lang,
          title: '',
          channels: extractChannels(details),
          isDefault: /\(default\)/i.test(details),
        };
        audioTracks.push(track);
        activeAudioTrack = track;
      } else {
        activeSection = 'other';
        activeAudioTrack = null;
      }
      continue;
    }

    if (activeSection === 'audio' && activeAudioTrack && !activeAudioTrack.title) {
      const titleMatch = line.match(titleRegex);
      if (titleMatch) {
        activeAudioTrack.title = titleMatch[1].trim();
      }
    }
  }

  return {
    available: true,
    durationSec,
    videoCodec,
    is10Bit,
    audioTracks,
  };
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function killProcessQuietly(proc: ChildProcess): void {
  if (proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill('SIGKILL');
  } catch {
    try {
      proc.kill();
    } catch {
      // Ignore termination errors
    }
  }
}

function handleProbeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  searchParams: URLSearchParams
): void {
  if (!ffmpegPath) {
    sendJson(res, 503, { available: false, error: 'FFmpeg binary unavailable' });
    return;
  }

  const parsedUrl = validateTargetUrl(searchParams.get('url'));
  if (!parsedUrl) {
    sendJson(res, 400, { error: 'Invalid or disallowed stream URL' });
    return;
  }

  const cacheKey = `${parsedUrl.origin}${parsedUrl.pathname}`;
  const cached = probeCache.get(cacheKey);
  if (cached) {
    sendJson(res, 200, cached);
    return;
  }

  const proc = spawn(
    ffmpegPath,
    ['-hide_banner', '-analyzeduration', '5000000', '-probesize', '5000000', '-i', parsedUrl.toString()],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
  );

  let stderr = '';
  let settled = false;

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      killProcessQuietly(proc);
      sendJson(res, 504, { error: 'Stream probe timed out' });
    }
  }, PROBE_TIMEOUT_MS);

  const onCloseClient = () => {
    if (!settled) {
      settled = true;
      clearTimeout(timer);
      killProcessQuietly(proc);
    }
  };
  req.once('close', onCloseClient);
  res.once('close', onCloseClient);

  proc.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length < 131072) {
      stderr += chunk.toString('utf8');
    }
  });

  proc.once('error', () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    sendJson(res, 502, { error: 'Failed to execute FFmpeg probe' });
  });

  proc.once('close', () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    const parsed = parseFfmpegProbeOutput(stderr);
    if (!parsed.videoCodec && parsed.audioTracks.length === 0) {
      sendJson(res, 502, { error: 'Could not read stream metadata' });
      return;
    }
    setProbeCache(cacheKey, parsed);
    sendJson(res, 200, parsed);
  });
}

function handleRemuxRequest(
  req: IncomingMessage,
  res: ServerResponse,
  searchParams: URLSearchParams
): void {
  if (!ffmpegPath) {
    sendJson(res, 503, { error: 'FFmpeg binary unavailable' });
    return;
  }

  const parsedUrl = validateTargetUrl(searchParams.get('url'));
  if (!parsedUrl) {
    sendJson(res, 400, { error: 'Invalid or disallowed stream URL' });
    return;
  }

  const rawStart = Number(searchParams.get('start'));
  const startSec = Number.isFinite(rawStart) && rawStart > 0 ? rawStart : 0;

  const rawAudio = Number(searchParams.get('audio'));
  const audioIdx = Number.isFinite(rawAudio) && rawAudio >= 0 ? Math.floor(rawAudio) : 0;

  const transcodeVideo = searchParams.get('transcodeVideo') === '1';
  const vcodec = (searchParams.get('vcodec') || '').trim().toLowerCase();

  const args: string[] = ['-hide_banner', '-loglevel', 'error'];
  if (startSec > 0) {
    args.push('-ss', startSec.toFixed(3));
  }
  args.push(
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '5',
    '-i',
    parsedUrl.toString(),
    '-map',
    '0:v:0',
    '-map',
    `0:a:${audioIdx}?`,
    '-sn',
    '-dn'
  );

  if (transcodeVideo) {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '22',
      '-vf',
      "scale='min(1920,iw)':-2,format=yuv420p",
      '-maxrate',
      '8M',
      '-bufsize',
      '16M',
      '-g',
      '48'
    );
  } else {
    args.push('-c:v', 'copy');
    if (vcodec === 'hevc') {
      args.push('-tag:v', 'hvc1');
    }
  }

  args.push(
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-b:a',
    '192k',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    'pipe:1'
  );

  const proc = spawn(ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let streamStarted = false;
  let finished = false;
  let stderrSnippet = '';

  const cleanup = () => {
    if (!finished) {
      finished = true;
      killProcessQuietly(proc);
    }
  };

  req.once('close', cleanup);
  res.once('close', cleanup);

  proc.stderr?.on('data', (chunk: Buffer) => {
    if (stderrSnippet.length < 2048) {
      stderrSnippet += chunk.toString('utf8');
    }
  });

  proc.stdout?.on('data', (chunk: Buffer) => {
    if (finished || res.writableEnded) return;
    if (!streamStarted) {
      streamStarted = true;
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
      });
    }
    const canContinue = res.write(chunk);
    if (!canContinue) {
      proc.stdout?.pause();
      res.once('drain', () => {
        if (!finished) {
          proc.stdout?.resume();
        }
      });
    }
  });

  proc.stdout?.once('end', () => {
    if (streamStarted && !res.writableEnded) {
      res.end();
    }
  });

  proc.once('error', () => {
    if (finished) return;
    finished = true;
    if (!streamStarted) {
      sendJson(res, 502, { error: 'Failed to spawn FFmpeg remuxer' });
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  proc.once('close', (code) => {
    if (finished) return;
    finished = true;
    if (!streamStarted) {
      if (code !== 0) {
        const safeErr = stderrSnippet.replace(/https?:\/\/\S+/gi, '[redacted-url]').trim();
        console.warn('[streamTranscoder] FFmpeg exited before output:', safeErr || code);
      }
      sendJson(res, 502, { error: 'Stream remux failed before output' });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
}

const ALLOWED_CORS_ORIGIN =
  /^(?:http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?|https:\/\/[a-z0-9-]+\.vercel\.app)$/i;

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const originHeader = req.headers.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (!origin || !ALLOWED_CORS_ORIGIN.test(origin)) return;

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function attachStreamMiddleware(middlewares: Connect.Server): void {
  middlewares.use((req, res, next) => {
    const rawUrl = req.url || '';
    if (!rawUrl.startsWith('/__stream/')) {
      next();
      return;
    }

    applyCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    const parsedReq = new URL(rawUrl, 'http://localhost');
    if (parsedReq.pathname === '/__stream/health') {
      sendJson(res, 200, { available: Boolean(ffmpegPath) });
      return;
    }

    if (parsedReq.pathname === '/__stream/probe') {
      handleProbeRequest(req, res, parsedReq.searchParams);
      return;
    }

    if (parsedReq.pathname === '/__stream/remux') {
      handleRemuxRequest(req, res, parsedReq.searchParams);
      return;
    }

    sendJson(res, 404, { error: 'Unknown stream endpoint' });
  });
}

/**
 * Vite plugin providing on-the-fly FFmpeg stream probing and fragmented MP4 remuxing/transcoding.
 */
export function streamTranscoderPlugin(): Plugin {
  return {
    name: 'streamflow-stream-transcoder',
    configureServer(server) {
      attachStreamMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachStreamMiddleware(server.middlewares);
    },
  };
}
