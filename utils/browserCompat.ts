export type CompatLevel = 'ok' | 'risky' | 'unsupported';

export interface BrowserCompat {
  level: CompatLevel;
  reasons: string[];
}

function defaultCanPlay(mime: string): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const video = document.createElement('video');
    if (video.canPlayType(mime) !== '') return true;
    const mediaSource = typeof window !== 'undefined' ? (window as any).MediaSource : undefined;
    if (mediaSource && typeof mediaSource.isTypeSupported === 'function') {
      return Boolean(mediaSource.isTypeSupported(mime));
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Checks whether a debrid video filename is likely playable directly inside the current browser.
 */
export function checkBrowserCompat(
  filename: string,
  canPlay: (mime: string) => boolean = defaultCanPlay
): BrowserCompat {
  const name = filename || '';
  const reasons: string[] = [];
  let level: CompatLevel = 'ok';

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isChromium = /Chrome|Edg\//.test(ua);

  const raiseLevel = (next: CompatLevel) => {
    if (next === 'unsupported') {
      level = 'unsupported';
    } else if (next === 'risky' && level === 'ok') {
      level = 'risky';
    }
  };

  if (/\.mkv\b/i.test(name) && !isChromium) {
    reasons.push('Conteneur MKV non pris en charge par ce navigateur');
    raiseLevel('unsupported');
  }

  if (/x265|hevc|h\.?265/i.test(name) && !canPlay('video/mp4; codecs="hvc1.2.4.L153.B0"')) {
    reasons.push('Vidéo HEVC (x265) non prise en charge par ce navigateur');
    raiseLevel('unsupported');
  }

  if (/\bDTS\b|DTS-HD|TrueHD|Atmos/i.test(name)) {
    reasons.push('Audio DTS/TrueHD non pris en charge par les navigateurs (lecture sans son)');
    raiseLevel('risky');
  }

  if (
    /\bAC-?3\b|\bE-?AC-?3\b|\bDDP?\b|DD\+|DD5/i.test(name) &&
    !canPlay('audio/mp4; codecs="ac-3"') &&
    !canPlay('audio/mp4; codecs="ec-3"')
  ) {
    reasons.push('Audio Dolby AC3/E-AC3 non pris en charge par ce navigateur (lecture sans son possible)');
    raiseLevel('risky');
  }

  return { level, reasons };
}
