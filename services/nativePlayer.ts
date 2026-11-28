import { Capacitor, PluginListenerHandle, registerPlugin } from '@capacitor/core';

export interface OpenInVlcOptions {
  url: string;
  title?: string;
  positionMs?: number;
}

export interface VlcPlaybackResult {
  positionMs: number;
  durationMs: number;
}

export interface NativePlaylistItem {
  title: string;
  url?: string;
  link?: string;
  startPositionMs?: number;
}

export interface PlayOptions {
  items: NativePlaylistItem[];
  startIndex: number;
  apiKey: string;
  networkCachingMs: number;
}

export interface PlayerEvent {
  type: 'progress' | 'ended' | 'closed' | 'error';
  index: number;
  positionMs: number;
  durationMs: number;
  message?: string;
}

export interface StreamFlowPlayerPlugin {
  isVlcInstalled(): Promise<{ installed: boolean }>;
  openInVlc(options: OpenInVlcOptions): Promise<VlcPlaybackResult>;
  openPlayStore(options?: { packageName?: string }): Promise<void>;
  play(options: PlayOptions): Promise<void>;
  addListener(
    eventName: 'playerEvent',
    listenerFunc: (event: PlayerEvent) => void
  ): Promise<PluginListenerHandle>;
}

export const StreamFlowPlayer = registerPlugin<StreamFlowPlayerPlugin>('StreamFlowPlayer');

export const isNativeApp = (): boolean => Capacitor.isNativePlatform();
