import { isDebridStreamUrl } from '../utils/vlcLauncher';

export interface AudioTrackInfo {
  index: number;
  codec: string;
  language: string;
  title: string;
  channels: string;
  isDefault: boolean;
}

export interface StreamProbeResult {
  available: boolean;
  durationSec: number;
  videoCodec: string | null;
  is10Bit: boolean;
  audioTracks: AudioTrackInfo[];
}

export interface PlaybackPlan {
  mode: 'direct' | 'remux';
  audioIndex: number;
  transcodeVideo: boolean;
  videoCodec: string | null;
}

const FRENCH_LANG_CODES = new Set(['fre', 'fra', 'fr', 'fr-fr', 'fr-ca']);
const LANGUAGE_LABELS: Record<string, string> = {
  fre: 'Français',
  fra: 'Français',
  fr: 'Français',
  'fr-fr': 'Français',
  'fr-ca': 'Français (CA)',
  eng: 'Anglais',
  en: 'Anglais',
  'en-us': 'Anglais',
  'en-gb': 'Anglais',
  spa: 'Espagnol',
  es: 'Espagnol',
  ger: 'Allemand',
  deu: 'Allemand',
  de: 'Allemand',
  ita: 'Italien',
  it: 'Italien',
  jpn: 'Japonais',
  ja: 'Japonais',
  kor: 'Coréen',
  ko: 'Coréen',
  por: 'Portugais',
  pt: 'Portugais',
  rus: 'Russe',
  ru: 'Russe',
  ara: 'Arabe',
  ar: 'Arabe',
  und: 'Indéterminé',
};

const CODEC_LABELS: Record<string, string> = {
  aac: 'AAC',
  ac3: 'AC3',
  eac3: 'EAC3',
  dts: 'DTS',
  dca: 'DTS',
  truehd: 'TrueHD',
  flac: 'FLAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
};

function defaultCanPlayMime(mime: string): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const video = document.createElement('video');
    if (video.canPlayType(mime) !== '') return true;
    const mediaSource = typeof window !== 'undefined' ? (window as any).MediaSource : undefined;
    return Boolean(mediaSource && typeof mediaSource.isTypeSupported === 'function' && mediaSource.isTypeSupported(mime));
  } catch {
    return false;
  }
}

export function browserSupportsHevcMp4(canPlay: (mime: string) => boolean = defaultCanPlayMime): boolean {
  return (
    canPlay('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
    canPlay('video/mp4; codecs="hev1.1.6.L93.B0"')
  );
}

let resolvedTranscoderBaseUrl: string | null | undefined;

async function probeHealthEndpoint(baseUrl: string, signal?: AbortSignal): Promise<boolean> {
  const timeoutController = new AbortController();
  const timeoutId = window.setTimeout(() => timeoutController.abort(), 800);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(`${baseUrl}/__stream/health`, {
      signal: timeoutController.signal,
      cache: 'no-store',
    });
    if (!res.ok) return false;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json')) return false;
    const data = await res.json();
    return Boolean(data?.available);
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Resolves the active FFmpeg transcoder base URL (same-origin Vite/preview server,
 * configured VITE_STREAM_SERVER_URL, or local companion on 127.0.0.1:4173 / 5173).
 */
export async function resolveTranscoderBaseUrl(signal?: AbortSignal): Promise<string | null> {
  if (resolvedTranscoderBaseUrl !== undefined && resolvedTranscoderBaseUrl !== null) {
    return resolvedTranscoderBaseUrl;
  }

  const configuredUrl = (import.meta.env.VITE_STREAM_SERVER_URL || '').trim().replace(/\/+$/, '');
  const candidates = configuredUrl
    ? [configuredUrl]
    : ['', 'http://127.0.0.1:4173', 'http://127.0.0.1:5173'];

  const deduped = Array.from(new Set(candidates));
  for (const base of deduped) {
    if (signal?.aborted) return null;
    if (await probeHealthEndpoint(base, signal)) {
      resolvedTranscoderBaseUrl = base;
      return base;
    }
  }

  return null;
}

/**
 * Checks whether a local Vite/Node FFmpeg stream transcoder middleware is running.
 */
export async function checkTranscoderHealth(signal?: AbortSignal): Promise<boolean> {
  const baseUrl = await resolveTranscoderBaseUrl(signal);
  return baseUrl !== null;
}

/**
 * Probes stream duration, video codec/bit-depth and audio tracks via /__stream/probe.
 * Returns null if the URL is not a debrid stream or if the transcoder endpoint is unavailable.
 */
export async function probeDebridStream(
  url: string,
  signal?: AbortSignal
): Promise<StreamProbeResult | null> {
  if (!isDebridStreamUrl(url)) return null;

  const baseUrl = await resolveTranscoderBaseUrl(signal);
  if (baseUrl === null) return null;

  try {
    const res = await fetch(`${baseUrl}/__stream/probe?url=${encodeURIComponent(url.trim())}`, {
      signal,
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json')) return null;
    const data = await res.json();
    if (!data?.available) return null;
    return {
      available: true,
      durationSec: typeof data.durationSec === 'number' && Number.isFinite(data.durationSec) ? data.durationSec : 0,
      videoCodec: typeof data.videoCodec === 'string' ? data.videoCodec.toLowerCase() : null,
      is10Bit: Boolean(data.is10Bit),
      audioTracks: Array.isArray(data.audioTracks) ? data.audioTracks : [],
    };
  } catch {
    return null;
  }
}

/**
 * Picks the best default audio track: French first (by language code or VFF/VFQ/VF/French title),
 * otherwise the stream's marked default track, otherwise track 0.
 */
export function selectPreferredAudioTrack(tracks: AudioTrackInfo[]): number {
  if (!tracks || tracks.length === 0) return 0;

  const frenchByLangOrTitle = tracks.find((t) => {
    const lang = (t.language || '').trim().toLowerCase();
    const title = (t.title || '').trim();
    return (
      FRENCH_LANG_CODES.has(lang) ||
      /\b(vff|vfq|vfb|vf|truefrench|french|fran[cç]ais)\b/i.test(title)
    );
  });
  if (frenchByLangOrTitle) return frenchByLangOrTitle.index;

  const defaultTrack = tracks.find((t) => t.isDefault);
  if (defaultTrack) return defaultTrack.index;

  return tracks[0].index ?? 0;
}

/**
 * Formats an audio track into a concise French label for UI controls.
 */
export function formatAudioTrackLabel(track: AudioTrackInfo, idx: number): string {
  const langKey = (track.language || '').trim().toLowerCase();
  const langLabel = LANGUAGE_LABELS[langKey] || (langKey ? langKey.toUpperCase() : `Piste ${idx + 1}`);
  const codecLabel = CODEC_LABELS[(track.codec || '').toLowerCase()] || (track.codec || '').toUpperCase();
  const detailParts = [codecLabel, track.channels].filter(Boolean);
  const techSuffix = detailParts.join(' ');

  const title = (track.title || '').trim();
  if (title) {
    const cleanTitle = title.length > 24 ? `${title.slice(0, 24)}…` : title;
    const prefix = langKey && !cleanTitle.toLowerCase().includes(langLabel.toLowerCase())
      ? `${langLabel} (${cleanTitle}`
      : `(${cleanTitle}`;
    return techSuffix ? `${prefix} · ${techSuffix})` : `${prefix})`;
  }

  return techSuffix ? `${langLabel} (${techSuffix})` : langLabel;
}

/**
 * Decides between direct playback vs progressive fragmented-MP4 remux/transcode.
 */
export function buildPlaybackPlan(
  probe: StreamProbeResult,
  filename: string,
  canPlay: (mime: string) => boolean = defaultCanPlayMime
): PlaybackPlan {
  const isDirectCompatibleAudio =
    probe.audioTracks.length === 1 &&
    ['aac', 'mp3', 'opus'].includes((probe.audioTracks[0].codec || '').toLowerCase());

  if (
    probe.videoCodec === 'h264' &&
    !probe.is10Bit &&
    !/\.avi$/i.test(filename || '') &&
    isDirectCompatibleAudio
  ) {
    return {
      mode: 'direct',
      audioIndex: 0,
      transcodeVideo: false,
      videoCodec: probe.videoCodec,
    };
  }

  const audioIndex = selectPreferredAudioTrack(probe.audioTracks);
  const canCopyVideo =
    (probe.videoCodec === 'h264' && !probe.is10Bit) ||
    (probe.videoCodec === 'hevc' && !probe.is10Bit && browserSupportsHevcMp4(canPlay));

  return {
    mode: 'remux',
    audioIndex,
    transcodeVideo: !canCopyVideo,
    videoCodec: probe.videoCodec,
  };
}

/**
 * Builds the /__stream/remux URL for fragmented MP4 playback.
 */
export function buildRemuxStreamUrl(params: {
  url: string;
  startSec: number;
  audioIndex: number;
  transcodeVideo: boolean;
  videoCodec: string | null;
}): string {
  const sp = new URLSearchParams({
    url: params.url.trim(),
    start: Math.max(0, params.startSec).toFixed(2),
    audio: String(Math.max(0, Math.floor(params.audioIndex))),
    transcodeVideo: params.transcodeVideo ? '1' : '0',
    vcodec: params.videoCodec || '',
  });
  const baseUrl = resolvedTranscoderBaseUrl ?? '';
  return `${baseUrl}/__stream/remux?${sp.toString()}`;
}
