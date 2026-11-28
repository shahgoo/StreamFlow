import { test, expect } from '@playwright/test';

test.describe('Lecteur Web HTML5', () => {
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
});
