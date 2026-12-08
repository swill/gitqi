// Unsupported-browser guard. When the File System Access API is missing,
// GitQi must stop and say why instead of leaving a dead page.
//
// The README tells users to load gitqi.js from <head>, where document.body
// doesn't exist yet while the script runs. The head fixture covers that
// placement; every other fixture loads the script at the end of <body>.
//
// Browsers present "no API" by not exposing window.showDirectoryPicker at
// all: Firefox, Safari, and Brave with its flag off (desktop).

const { test, expect } = require('@playwright/test');
const { setupEditor } = require('../helpers/setup');

const HEAD_FIXTURE = '/tests/fixtures/head/index.html';
const BODY_FIXTURE = '/tests/fixtures/site/index.html';

function hidePicker() {
  delete window.showDirectoryPicker;
  delete Window.prototype.showDirectoryPicker;
}

function stubBrave({ mobile = false } = {}) {
  Object.defineProperty(navigator, 'brave', {
    value: { isBrave: () => Promise.resolve(true) },
    configurable: true,
  });
  Object.defineProperty(navigator, 'userAgentData', {
    value: { brands: [{ brand: 'Chromium', version: '1' }, { brand: 'Brave', version: '1' }], mobile },
    configurable: true,
  });
}

function collectPageErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

for (const [placement, fixture] of [['<head>', HEAD_FIXTURE], ['end of <body>', BODY_FIXTURE]]) {
  test(`Script in ${placement}: unsupported browser gets an explanation`, async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.addInitScript(hidePicker);
    await page.goto(fixture);

    const overlay = page.locator('#__gitqi-unsupported');
    await expect(overlay).toBeVisible();
    await expect(overlay.getByRole('heading')).toHaveText('Unsupported Browser');
    await expect(overlay).toContainText('Chrome');
    await expect(overlay).not.toContainText('brave://');

    // The editor never activates.
    await expect(page.locator('#__gitqi-toolbar')).toHaveCount(0);
    await expect(page.locator('#__gitqi-access-banner')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('Brave on desktop: points at the flag that enables the API', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.addInitScript(hidePicker);
  await page.addInitScript(stubBrave);
  await page.goto(HEAD_FIXTURE);

  const overlay = page.locator('#__gitqi-unsupported');
  await expect(overlay.getByRole('heading')).toHaveText('Turn on folder access in Brave');
  await expect(page.locator('#__gitqi-brave-flag')).toHaveText('brave://flags/#file-system-access-api');
  await expect(overlay).toContainText('Enabled');
  await expect(overlay).toContainText('Relaunch');
  await expect(overlay.getByRole('button', { name: 'Copy' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('Brave on mobile: generic message, since the flag is desktop-only', async ({ page }) => {
  await page.addInitScript(hidePicker);
  await page.addInitScript(stubBrave, { mobile: true });
  await page.goto(HEAD_FIXTURE);

  const overlay = page.locator('#__gitqi-unsupported');
  await expect(overlay.getByRole('heading')).toHaveText('Unsupported Browser');
  await expect(overlay).not.toContainText('brave://');
});

test('Supported browser with script in <head>: editor activates normally', async ({ page }) => {
  await setupEditor(page, HEAD_FIXTURE);

  await expect(page.locator('#__gitqi-unsupported')).toHaveCount(0);
  await expect(page.locator('#__gitqi-toolbar')).toBeVisible();
});
