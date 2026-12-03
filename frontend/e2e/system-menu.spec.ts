import { expect, test, type Page } from '@playwright/test';

const SDK_404 = '/plugin-ui-sdk/display.js';

test.use({ locale: 'zh-CN' });

function collectFailures(page: Page): string[] {
  const failures: string[] = [];
  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.location().url.includes(SDK_404)) {
      failures.push(`console.error: ${message.text()}`);
    }
  });
  return failures;
}

async function bootAndWaitForTick(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();
  const tickEl = page.locator('[data-sim-tick]');
  await expect(tickEl).toBeAttached();
  await expect
    .poll(async () => Number((await tickEl.getAttribute('data-sim-tick')) ?? '-1'), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);
}

test('Esc opens Pause Hub, steps layer-by-layer through Settings, preserves Space tactical pause, and blocks battlefield keys', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await bootAndWaitForTick(page);

  const topCenter = page.locator('[data-hud-slot="topCenter"]');
  const readTick = async () =>
    Number((await page.locator('[data-sim-tick]').getAttribute('data-sim-tick')) ?? '0');

  // 1) Running sim -> Esc opens Pause Hub & auto-pauses; F2 inside menu must not switch mode.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await expect(page.locator('[data-system-overlay="pause"]')).toContainText('继续游戏');

  await page.keyboard.press('F2');
  await expect(page.locator('[data-mode="command"]')).toBeVisible();

  const tickPaused = await readTick();
  await page.waitForTimeout(250);
  expect(await readTick()).toBe(tickPaused);

  // 2) Open Settings -> Esc returns to Pause Hub -> Esc returns to battlefield & resumes.
  await page.getByRole('button', { name: '系统设置' }).click();
  await expect(page.locator('[data-system-overlay="settings"]')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect.poll(readTick, { timeout: 5_000 }).toBeGreaterThan(tickPaused);

  // 3) Space tactical pause -> open Pause Hub via GaugePill trigger -> close -> stays paused!
  await page.keyboard.press('Space');
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  await page.getByTestId('system-menu-trigger').click();
  await expect(page.locator('[data-system-overlay="pause"]')).toContainText('返回战术暂停');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Controls tab swaps conflicting keys, updates HUD keycaps live, and persists across reload', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await bootAndWaitForTick(page);

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '键位与操控' }).click();

  const pauseRow = page.locator('[data-keybinding-action="global.pause"]');
  await expect(pauseRow).toBeVisible();
  await pauseRow.getByRole('button', { name: /修改/ }).first().click();
  await page.keyboard.press('Tab');

  await expect(page.getByRole('alert')).toContainText('Tab');
  await page.getByRole('button', { name: '一键交换' }).click();

  // HUD GaugePill pause button should now show Tab live!
  const topCenter = page.locator('[data-hud-slot="topCenter"]');
  await expect(topCenter).toContainText('Tab');

  // Reload and verify persistence.
  await page.reload();
  await expect(page.locator('[data-sim-tick]')).toBeAttached();
  await expect(page.locator('[data-hud-slot="topCenter"]')).toContainText('Tab');

  expect(failures).toEqual([]);
});

test('800x600 Settings drawer keeps nav rail anchored with 0px shift and zero overflow across all 3 tabs', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.setViewportSize({ width: 800, height: 600 });
  await bootAndWaitForTick(page);

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  const dialog = page.locator('[data-system-overlay="settings"]');
  await expect(dialog).toBeVisible();

  const nav = page.locator('[data-settings-nav="true"]');
  await expect(nav).toBeVisible();
  await expect.poll(async () => (await nav.boundingBox())?.x ?? -1, { timeout: 2_000 }).toBe(16);
  const baseNavBox = await nav.boundingBox();
  expect(baseNavBox).not.toBeNull();

  for (const tabName of ['常规与显示', '画面与性能', '键位与操控'] as const) {
    await page.getByRole('tab', { name: tabName }).click();
    const curNavBox = await nav.boundingBox();
    expect(curNavBox?.x).toBe(baseNavBox?.x);
    expect(curNavBox?.y).toBe(baseNavBox?.y);
    expect(curNavBox?.width).toBe(baseNavBox?.width);

    const box = await dialog.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
    }));
    expect(box.scrollW).toBeLessThanOrEqual(box.innerW);
    expect(box.scrollH).toBeLessThanOrEqual(box.innerH);
  }

  expect(failures).toEqual([]);
});

test('Behind-modal HUD is inert and Pause Hub keyboard nav works without re-clicking triggers or unpausing', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await bootAndWaitForTick(page);

  const readTick = async () =>
    Number((await page.locator('[data-sim-tick]').getAttribute('data-sim-tick')) ?? '0');

  // 1) Click system-menu-trigger (≡), then ArrowDown -> Enter must open Settings (not re-click ≡).
  await page.getByTestId('system-menu-trigger').click();
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-system-overlay="settings"]')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);

  // 2) Click GaugePill Pause button (leaving DOM focus on HUD), open Pause Hub via Esc,
  //    then press Enter on focused primary CTA -> closes cleanly without unpausing behind modal.
  const topCenter = page.locator('[data-hud-slot="topCenter"]');
  await topCenter.getByRole('button', { name: /暂停/ }).click();
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  await page.keyboard.press('Escape');
  const pauseDialog = page.locator('[data-system-overlay="pause"]');
  await expect(pauseDialog).toBeVisible();
  await expect(pauseDialog).toContainText('返回战术暂停');

  await page.keyboard.press('Enter');
  await expect(pauseDialog).toHaveCount(0);
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  const tickStillPaused = await readTick();
  await page.waitForTimeout(200);
  expect(await readTick()).toBe(tickStillPaused);

  expect(failures).toEqual([]);
});

test('Esc clears Controls search input first, then leaves Settings, and leaves Settings from Graphics range slider', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await bootAndWaitForTick(page);

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '键位与操控' }).click();

  const searchInput = page.getByRole('searchbox');
  await searchInput.click();
  await searchInput.fill('暂停');
  await expect(searchInput).toBeFocused();
  await expect(searchInput).toHaveValue('暂停');

  // First Esc clears search while staying inside Settings.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="settings"]')).toBeVisible();
  await expect(searchInput).toHaveValue('');

  // Second Esc returns to Pause Hub.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();

  // Open Graphics tab, focus the Grass Density range slider, press Esc -> returns to Pause Hub.
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '画面与性能' }).click();
  const slider = page.getByRole('slider', { name: '草密度' });
  await slider.focus();
  await expect(slider).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();

  expect(failures).toEqual([]);
});

test('Restart confirmation resets the match while preserving toggled info2d preference across restart and reload', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await bootAndWaitForTick(page);

  // Switch to Build mode so we can deterministically verify match reset returns to Command mode.
  await page.keyboard.press('F2');
  await expect(page.locator('[data-mode="build"]')).toBeVisible();

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();

  const info2dSwitch = page.getByRole('switch', { name: '2D 信息视图' });
  await expect(info2dSwitch).toHaveAttribute('aria-checked', 'true');
  await info2dSwitch.click();
  await expect(info2dSwitch).toHaveAttribute('aria-checked', 'false');

  // Return to Pause Hub and confirm Restart.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await page.getByRole('button', { name: '重新开始本局' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: '确认重开' }).click();

  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect(page.locator('[data-mode="command"]')).toBeVisible();
  await expect
    .poll(
      async () =>
        Number((await page.locator('[data-sim-tick]').getAttribute('data-sim-tick')) ?? '-1'),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(0);

  // Verify info2d stayed off after Restart.
  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await expect(page.getByRole('switch', { name: '2D 信息视图' })).toHaveAttribute(
    'aria-checked',
    'false',
  );

  // Reload and verify info2d stayed persisted.
  await page.reload();
  await expect(page.locator('[data-sim-tick]')).toBeAttached();
  await expect
    .poll(
      async () =>
        Number((await page.locator('[data-sim-tick]').getAttribute('data-sim-tick')) ?? '-1'),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await expect(page.getByRole('switch', { name: '2D 信息视图' })).toHaveAttribute(
    'aria-checked',
    'false',
  );

  expect(failures).toEqual([]);
});

test.describe('English (en-US) 800x600 Settings layout', () => {
  test.use({ locale: 'en-US' });

  test('keeps nav rail anchored with 0px shift and zero overflow across all 3 English tabs', async ({
    page,
  }) => {
    const failures = collectFailures(page);
    await page.setViewportSize({ width: 800, height: 600 });
    await bootAndWaitForTick(page);

    await page.getByTestId('system-menu-trigger').click();
    await page.getByRole('button', { name: 'Settings' }).click();
    const dialog = page.locator('[data-system-overlay="settings"]');
    await expect(dialog).toBeVisible();

    const nav = page.locator('[data-settings-nav="true"]');
    await expect(nav).toBeVisible();
    await expect.poll(async () => (await nav.boundingBox())?.x ?? -1, { timeout: 2_000 }).toBe(16);
    const baseNavBox = await nav.boundingBox();
    expect(baseNavBox).not.toBeNull();

    for (const tabName of [
      'General & Display',
      'Graphics & Performance',
      'Controls & Keys',
    ] as const) {
      await page.getByRole('tab', { name: tabName }).click();
      const curNavBox = await nav.boundingBox();
      expect(curNavBox?.x).toBe(baseNavBox?.x);
      expect(curNavBox?.y).toBe(baseNavBox?.y);
      expect(curNavBox?.width).toBe(baseNavBox?.width);

      const box = await dialog.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        scrollH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
      }));
      expect(box.scrollW).toBeLessThanOrEqual(box.innerW);
      expect(box.scrollH).toBeLessThanOrEqual(box.innerH);

      const panelOverflow = await page
        .getByRole('tabpanel')
        .evaluate((el) => ({ scrollW: el.scrollWidth, clientW: el.clientWidth }));
      expect(panelOverflow.scrollW).toBeLessThanOrEqual(panelOverflow.clientW + 1);
    }

    expect(failures).toEqual([]);
  });
});
