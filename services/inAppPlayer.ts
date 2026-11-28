import { PluginListenerHandle } from '@capacitor/core';
import { NativePlaylistItem, StreamFlowPlayer } from './nativePlayer';
import { WatchHistoryService } from './watchHistory';

export interface PlaylistEntry {
  filename: string;
  link: string;
  magnetId: number;
  fileIndex: number;
  tmdbData?: any;
}

export const NETWORK_CACHING_KEY = 'sf_network_caching_ms';

const DEFAULT_CACHING_MS = 3000;
let activeListener: PluginListenerHandle | null = null;

/** Reads the configured LibVLC network buffer size (500-20000 ms, default 3000 ms). */
export function getNetworkCachingMs(): number {
  try {
    const raw = window.localStorage.getItem(NETWORK_CACHING_KEY);
    if (!raw) return DEFAULT_CACHING_MS;
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed)) return DEFAULT_CACHING_MS;
    return Math.min(20000, Math.max(500, parsed));
  } catch {
    return DEFAULT_CACHING_MS;
  }
}

/** Launches the native LibVLC player with a playlist and syncs progress back to WatchHistoryService. */
export async function playInApp(
  entries: PlaylistEntry[],
  startIndex: number,
  apiKey: string,
  current?: { url: string; startPositionMs: number }
): Promise<void> {
  if (activeListener) {
    try {
      await activeListener.remove();
    } catch {
      // Ignore cleanup errors from stale listeners
    }
    activeListener = null;
  }

  activeListener = await StreamFlowPlayer.addListener('playerEvent', (ev) => {
    console.info('[player]', ev.type, ev.index);
    if (ev.type === 'error' || ev.durationMs <= 0) return;

    const entry = entries[ev.index];
    if (!entry || entry.magnetId === undefined || entry.fileIndex === undefined) return;

    const posMs = ev.type === 'ended' ? ev.durationMs : ev.positionMs;
    WatchHistoryService.saveProgress(
      entry.magnetId,
      entry.fileIndex,
      entry.filename,
      posMs / 1000,
      ev.durationMs / 1000,
      entry.tmdbData
    ).catch((err) => {
      console.error('[player] history sync error', err);
    });
  });

  const safeStartIndex = Math.min(Math.max(0, startIndex), Math.max(0, entries.length - 1));
  const items: NativePlaylistItem[] = entries.map((entry, idx) => {
    if (idx === safeStartIndex && current?.url) {
      return {
        title: entry.filename,
        url: current.url,
        startPositionMs: current.startPositionMs,
      };
    }
    const existing = WatchHistoryService.getProgress(entry.magnetId, entry.fileIndex);
    return {
      title: entry.filename,
      link: entry.link,
      startPositionMs: (existing?.currentTime || 0) * 1000,
    };
  });

  await StreamFlowPlayer.play({
    items,
    startIndex: safeStartIndex,
    apiKey,
    networkCachingMs: getNetworkCachingMs(),
  });
}
