/**
 * Returns true if the URL is an HTTPS stream hosted on Alldebrid / debrid.it domains.
 */
export function isDebridStreamUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  return (
    host === 'debrid.it' ||
    host.endsWith('.debrid.it') ||
    host === 'alldebrid.com' ||
    host.endsWith('.alldebrid.com')
  );
}

/**
 * Generates and downloads a one-click .m3u playlist file so VLC opens the stream on Desktop.
 */
export function downloadVlcM3u(streamUrl: string, filename: string): void {
  const cleanUrl = streamUrl.trim();
  if (!cleanUrl) return;

  const cleanTitle = (filename || 'StreamFlow')
    .replace(/[\r\n]+/g, ' ')
    .replace(/,/g, ' ')
    .trim();

  const baseName = (filename || 'streamflow')
    .replace(/\.[^/.]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'streamflow';

  const content = `#EXTM3U\n#EXTINF:-1,${cleanTitle || 'StreamFlow'}\n${cleanUrl}\n`;
  const blob = new Blob([content], { type: 'audio/x-mpegurl;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `${baseName}.m3u`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 2000);
}
