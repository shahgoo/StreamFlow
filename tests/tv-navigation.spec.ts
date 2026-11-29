import { test, expect } from '@playwright/test';

test.describe('Navigation TV (D-pad)', () => {
  test('Active tv-mode et permet de naviguer au clavier dans Paramètres et vers la barre latérale', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('streamflow_tv_mode', '1');
    });

    await page.goto('/#/settings');

    const html = page.locator('html');
    await expect(html).toHaveClass(/tv-mode/);
    await expect(page.getByText('Configuration Alldebrid')).toBeVisible();

    // Wait for initial TV autofocus (300ms delay after load)
    await page.waitForTimeout(400);

    await page.keyboard.press('ArrowDown');
    const firstActive = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? { tag: el.tagName, placeholder: el.getAttribute('placeholder') || '', text: el.textContent?.trim() || '' } : null;
    });
    expect(firstActive).not.toBeNull();
    expect(firstActive?.tag).not.toBe('BODY');

    await page.keyboard.press('ArrowDown');
    const secondActive = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? { tag: el.tagName, placeholder: el.getAttribute('placeholder') || '', text: el.textContent?.trim() || '' } : null;
    });
    expect(secondActive).not.toBeNull();
    expect(secondActive?.tag).not.toBe('BODY');
    expect(JSON.stringify(secondActive)).not.toBe(JSON.stringify(firstActive));

    let insideNav = false;
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('ArrowLeft');
      insideNav = await page.evaluate(() => !!document.activeElement?.closest('nav'));
      if (insideNav) break;
    }
    expect(insideNav).toBe(true);
  });

  test('N active pas tv-mode avec le User-Agent StreamFlowMobile/1.0', async ({ browser }) => {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36 StreamFlowMobile/1.0',
    });
    const page = await context.newPage();
    await page.goto('/#/settings');
    await expect(page.getByText('Configuration Alldebrid')).toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/tv-mode/);
    await context.close();
  });
});
