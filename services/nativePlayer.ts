import { Capacitor, registerPlugin } from '@capacitor/core';

export interface OpenInVlcOptions {
  url: string;
  title?: string;
  positionMs?: number;
}

export interface VlcPlaybackResult {
  positionMs: number;
  durationMs: number;
}

export interface StreamFlowPlayerPlugin {
  isVlcInstalled(): Promise<{ installed: boolean }>;
  openInVlc(options: OpenInVlcOptions): Promise<VlcPlaybackResult>;
  openPlayStore(options?: { packageName?: string }): Promise<void>;
}

export const StreamFlowPlayer = registerPlugin<StreamFlowPlayerPlugin>('StreamFlowPlayer');

export const isNativeApp = (): boolean => Capacitor.isNativePlatform();
