// Publish flow — exercises the GitHub mock end-to-end.
//
// Sets up GitHub credentials, edits a heading, clicks Publish, then
// asserts the file landed in the mock repo with the new content (and
// with the editor script tags stripped, since publish uses
// serialize({ local: false })).

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const {
  setupEditor,
  configureGitHub,
  getGitHubRepo,
  getGitHubCalls,
  readGitHubFile,
  waitForGitHub,
} = require('../helpers/setup');

const FIXTURE = '/tests/fixtures/site/index.html';

test('Publish writes the current page to GitHub with editor scripts stripped', async ({ page }) => {
  await setupEditor(page, FIXTURE, {
    secrets: {
      githubToken: 'fake-token',
      repo: 'testuser/testrepo',
      branch: 'main',
    },
    github: {
      // Pre-seed an existing index.html — exercises the getFileSHA → PUT
      // (with sha) update path, not the create-from-scratch path.
      initialFiles: {
        'index.html': '<!DOCTYPE html><html><body>old</body></html>',
      },
    },
  });

  // Make a content change so the published HTML is observably different.
  const heading = page.locator('[data-zone="hero"] h1[data-editable]');
  await heading.click({ clickCount: 3 });
  await page.keyboard.type('Published Headline');

  // Click Publish. The button is in the toolbar (no ID, identified by text).
  await page.getByRole('button', { name: 'Publish' }).click();

  // Wait for the mock repo to reflect the new content.
  await waitForGitHub(
    page,
    (repo) => {
      const html = repo.read('index.html');
      return html != null && html.includes('Published Headline');
    },
    { timeout: 10_000 }
  );

  const published = await readGitHubFile(page, 'index.html');
  expect(published).toContain('Published Headline');
  expect(published).not.toContain('Welcome to the Test Site');

  // Editor scripts MUST NOT appear in published output. serialize({local:false})
  // strips both the gitqi.js and secrets.js script tags.
  expect(published).not.toContain('gitqi.js');
  expect(published).not.toContain('secrets.js');

  // Pages inventory is published alongside the HTML so the editor can
  // re-discover the multi-page site after a fresh clone.
  const repo = await getGitHubRepo(page);
  expect(Object.keys(repo).sort()).toEqual(['gitqi-pages.json', 'index.html']);

  // PUT request shape: should have called getFileSHA (GET) then putFile (PUT)
  // for the existing index.html.
  const calls = await getGitHubCalls(page);
  const indexCalls = calls.filter((c) => c.path === 'index.html');
  expect(indexCalls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  expect(indexCalls[1].responseStatus).toBe(200);
});

test('Publish creates new files when they do not exist on GitHub yet', async ({ page }) => {
  await setupEditor(page, FIXTURE, {
    secrets: {
      githubToken: 'fake-token',
      repo: 'testuser/testrepo',
      branch: 'main',
    },
    // No initialFiles — empty repo. GitQi should hit 404 on getFileSHA
    // and then PUT without a sha (create path).
    github: {},
  });

  await page.getByRole('button', { name: 'Publish' }).click();

  await waitForGitHub(
    page,
    (repo) => repo.has('index.html') && repo.has('gitqi-pages.json'),
    { timeout: 10_000 }
  );

  const calls = await getGitHubCalls(page);
  const indexGets = calls.filter((c) => c.path === 'index.html' && c.method === 'GET');
  expect(indexGets[0].responseStatus).toBe(404); // file not present yet

  const indexPuts = calls.filter((c) => c.path === 'index.html' && c.method === 'PUT');
  expect(indexPuts[0].responseStatus).toBe(200); // create succeeded
});

// A pinned release URL (…/gitqi-1.2.0.js) doesn't contain the substring
// "gitqi.js", which is all v1.0.0 and v1.1.0 checked for, so pinned sites
// published with the editor tag still in place. Both strip paths are covered:
// the current page (serialize) and other pages read from disk (publishSite).
test('Publish strips pinned editor tags (gitqi-<version>.js) from every page', async ({ page }) => {
  const REPO_ROOT = path.resolve(__dirname, '..', '..');
  const PINNED = 'https://swill.github.io/gitqi/gitqi-9.9.9.js';
  const EDITOR_TAGS = '<script src="/gitqi.js"></script>';
  const PINNED_TAGS =
    '<script src="./secrets.js"></script>\n' +
    `  <script src="${PINNED}"></script>\n` +
    '  <script src="./js/site.js"></script>';

  // Serve the pinned URL (and its sibling google-fonts.json) from this repo,
  // so the code under test runs from a pinned-style address without network.
  await page.route('https://swill.github.io/gitqi/**', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    const isEditor = /^gitqi-[\d.]+\.js$/.test(name);
    route.fulfill({
      path: path.join(REPO_ROOT, isEditor ? 'gitqi.js' : name),
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': isEditor ? 'text/javascript' : 'application/json',
      },
    });
  });
  // secrets.js (SITE_SECRETS comes from setupEditor) and a user's own script.
  await page.route(/\/(secrets|js\/site)\.js$/, (route) =>
    route.fulfill({ body: '', contentType: 'text/javascript' })
  );
  await page.route('**/tests/fixtures/site/index.html', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace(EDITOR_TAGS, PINNED_TAGS) });
  });

  const aboutHtml = fs
    .readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'site', 'about.html'), 'utf8')
    .replace(EDITOR_TAGS, PINNED_TAGS);
  expect(aboutHtml).toContain(PINNED);

  await setupEditor(page, FIXTURE, {
    diskFiles: {
      'about.html': aboutHtml,
      'gitqi-pages.json': JSON.stringify({
        pages: [
          { file: 'index.html', title: 'Home', navLabel: 'Home' },
          { file: 'about.html', title: 'About', navLabel: 'About' },
        ],
      }),
    },
    secrets: { githubToken: 'fake-token', repo: 'testuser/testrepo', branch: 'main' },
    github: {},
  });

  // Sanity: the editor really is running from the pinned address.
  expect(await page.evaluate((src) => !!document.querySelector(`script[src="${src}"]`), PINNED)).toBe(true);

  await page.getByRole('button', { name: 'Publish' }).click();
  await waitForGitHub(page, (repo) => repo.has('index.html') && repo.has('about.html'), { timeout: 10_000 });

  for (const file of ['index.html', 'about.html']) {
    const published = await readGitHubFile(page, file);
    expect(published, file).not.toContain('gitqi-9.9.9.js');
    expect(published, file).not.toContain('secrets.js');
    // The user's own scripts are left alone.
    expect(published, file).toContain('<script src="./js/site.js"></script>');
  }
});
