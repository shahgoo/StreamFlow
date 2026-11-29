import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

function createTinyMp4Fixture(): Buffer {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static binary not found');
  }
  return execFileSync(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=320x180:d=7:r=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=7',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      '-f',
      'mp4',
      'pipe:1',
    ],
    { maxBuffer: 5 * 1024 * 1024 }
  );
}

test.describe('Lecteur Web HTML5', () => {
  test.use({ serviceWorkers: 'block' });

  test('Affiche les avertissements de compatibilité, ouvre le lecteur et gère le fallback en erreur', async ({ page }) => {
    await page.goto('/#/settings');

    await page.evaluate((usr) => {
      window.history.pushState({ usr, key: 'webplayer', idx: 1 }, '', '#/player');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, {
      streamUrl: 'http://localhost:5173/__missing__.mkv',
      filename: 'Film.Test.2160p.x265.DTS-HD.MA.mkv',
      magnetId: 1,
      fileIndex: 0,
    });

    const playInBrowserBtn = page.getByRole('button', { name: /Lire dans le navigateur/i });
    await expect(playInBrowserBtn).toBeVisible();
    await expect(page.getByText(/HEVC|DTS/i).first()).toBeVisible();

    await playInBrowserBtn.click();

    await expect(page.locator('video')).toBeAttached();
    await expect(
      page.getByRole('heading', { name: /Lecture impossible dans le navigateur/i })
    ).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: /Copier le lien/i }).first()).toBeVisible();

    await page.getByText(/^Fermer$/i).click();
    await expect(playInBrowserBtn).toBeVisible();
  });

  test('N affiche pas d alerte pour un fichier compatible H264/AAC', async ({ page }) => {
    await page.goto('/#/settings');

    await page.evaluate((usr) => {
      window.history.pushState({ usr, key: 'webplayer-ok', idx: 1 }, '', '#/player');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, {
      streamUrl: 'http://localhost:5173/__missing__.mp4',
      filename: 'Film.Compatible.2025.1080p.H264.AAC.mp4',
      magnetId: 2,
      fileIndex: 0,
    });

    await expect(page.getByRole('button', { name: /Lire dans le navigateur/i })).toBeVisible();
    await expect(page.getByText(/Compatibilité navigateur limitée/i)).toHaveCount(0);
  });

  test('Endpoints transcoder /__stream/health et protection SSRF sur /__stream/probe', async ({ request }) => {
    const healthRes = await request.get('/__stream/health');
    expect(healthRes.status()).toBe(200);
    const health = await healthRes.json();
    expect(health.available).toBe(true);

    const badProbe = await request.get('/__stream/probe?url=' + encodeURIComponent('https://example.com/evil.mkv'));
    expect(badProbe.status()).toBe(400);

    const localProbe = await request.get('/__stream/probe?url=' + encodeURIComponent('http://127.0.0.1/secret.mkv'));
    expect(localProbe.status()).toBe(400);

    const pnaPreflight = await request.fetch('/__stream/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://streamflow-app.vercel.app',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(pnaPreflight.status()).toBe(204);
    expect(pnaPreflight.headers()['access-control-allow-origin']).toBe('https://streamflow-app.vercel.app');
    expect(pnaPreflight.headers()['access-control-allow-private-network']).toBe('true');
  });

  test('Mode remux debrid : lit l audio décode, permet de changer de piste et télécharge le .m3u', async ({ page }) => {
    const mp4Buffer = createTinyMp4Fixture();
    const remuxAudioRequests: string[] = [];

    await page.route(/\/__stream\/probe/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          available: true,
          durationSec: 7,
          videoCodec: 'hevc',
          is10Bit: true,
          audioTracks: [
            { index: 0, codec: 'dts', language: 'eng', title: 'English DTS', channels: '5.1', isDefault: true },
            { index: 1, codec: 'eac3', language: 'fre', title: 'VFF', channels: '5.1', isDefault: false },
          ],
        }),
      });
    });

    await page.route(/\/__stream\/remux/, async (route) => {
      const reqUrl = new URL(route.request().url());
      remuxAudioRequests.push(reqUrl.searchParams.get('audio') || '');
      await route.fulfill({
        status: 200,
        contentType: 'video/mp4',
        body: mp4Buffer,
      });
    });

    await page.goto('/#/settings');

    await page.evaluate((usr) => {
      window.history.pushState({ usr, key: 'webplayer-remux', idx: 1 }, '', '#/player');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, {
      streamUrl: 'https://f1.debrid.it/dl/test/Film.MULTi.2160p.x265.DTS.mkv',
      filename: 'Film.MULTi.2160p.x265.DTS.mkv',
      magnetId: 3,
      fileIndex: 0,
    });

    await expect(page.getByText(/Audio & vidéo compatibles automatiquement/i)).toBeVisible();

    await page.getByRole('button', { name: /Lire dans le navigateur/i }).click();

    await expect(page.getByText(/Transcodage H\.264 \+ AAC/i)).toBeVisible();

    await page.waitForFunction(() => {
      const v = document.querySelector('video') as any;
      return v && v.currentTime > 3 && typeof v.webkitAudioDecodedByteCount === 'number' && v.webkitAudioDecodedByteCount > 0;
    }, null, { timeout: 10000 });

    await page.waitForTimeout(2500);
    await expect(page.getByText(/Aucun son détecté/i)).toHaveCount(0);
    expect(remuxAudioRequests[0]).toBe('1');

    const audioBtn = page.getByRole('button', { name: /FRE/i });
    await expect(audioBtn).toBeVisible();
    await audioBtn.click();

    await expect(page.getByRole('button', { name: /Français/i })).toBeVisible();
    const englishTrackBtn = page.getByRole('button', { name: /Anglais/i });
    await expect(englishTrackBtn).toBeVisible();
    await englishTrackBtn.click();

    await expect.poll(() => remuxAudioRequests.includes('0')).toBe(true);

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'VLC (.m3u)', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Film.MULTi.2160p.x265.DTS.m3u');
  });
});
