import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import {
  getHandbookPage,
  listHandbookPages,
  loadHandbook,
  renderSdkDirective,
  resetHandbookCache,
} from './services/handbookService.js';

describe('Built-in Handbook service', () => {
  it('lists generated SDK pages first, then Markdown guides', () => {
    resetHandbookCache();
    const items = listHandbookPages();
    const ids = items.map((p) => p.id);
    for (const id of ['sdk/overview', 'sdk/date', 'code-node/getting-started', 'code-node/sdk-recipes']) {
      expect(ids).toContain(id);
    }
    expect(items[0].group).toBe('Code SDK');
    expect(items[0].id).toBe('sdk/overview');
    expect(items.find((p) => p.id === 'sdk/date')?.generated).toBe(true);
    expect(items.find((p) => p.id === 'code-node/getting-started')?.generated).toBe(false);
    expect(items.find((p) => p.id === 'code-node/getting-started')?.title).toBe('Code Node: Getting Started');
  });

  it('renders SDK reference pages with runnable examples', () => {
    const page = getHandbookPage('sdk/date');
    expect(page?.markdown).toContain('sdk.date.parse');
    expect(page?.markdown).toContain("sdk.date.parse('01/12/2568') // → '2025-12-01'");
  });

  it('overview states the JS-only, UTC and twoDigitYear rules', () => {
    const md = getHandbookPage('sdk/overview')?.markdown ?? '';
    expect(md).toContain('JavaScript-only');
    expect(md).toContain('UTC');
    expect(md).toContain('twoDigitYear');
  });

  it('expands sdk directives in Markdown guides', () => {
    const md = getHandbookPage('code-node/sdk-recipes')?.markdown ?? '';
    expect(md).not.toContain('<!-- sdk:');
    expect(md).toContain('### sdk.arr.diffBy');
  });

  it('renderSdkDirective returns null for unknown functions', () => {
    expect(renderSdkDirective('nope.x')).toBeNull();
    expect(renderSdkDirective('str.clean')).toContain('### sdk.str.clean');
  });

  it('strict loading fails on unknown directives; lenient loading keeps the text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-handbook-'));
    try {
      fs.mkdirSync(path.join(dir, 'g'));
      fs.writeFileSync(path.join(dir, 'g', 'p.md'), '# Page\n\n<!-- sdk:nope.x -->\n');
      fs.writeFileSync(
        path.join(dir, '_index.json'),
        JSON.stringify({ groups: [{ name: 'G', pages: [{ id: 'g/p', file: 'g/p.md', order: 1, tags: [] }] }] })
      );
      const dirUrl = pathToFileURL(dir + path.sep);
      expect(() => loadHandbook({ strict: true, dir: dirUrl })).toThrow(/nope\.x/);
      const pages = loadHandbook({ strict: false, dir: dirUrl });
      expect(pages.find((p) => p.id === 'g/p')?.markdown).toContain('<!-- sdk:nope.x -->');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the shipped handbook loads strictly', () => {
    expect(() => loadHandbook({ strict: true })).not.toThrow();
  });
});

describe('Handbook routes', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-handbook-routes-'));
  let backend: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('GET /api/handbook lists pages', async () => {
    const res = await backend.app.inject({ method: 'GET', url: '/api/handbook' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ id: string }> };
    expect(body.items.map((p) => p.id)).toContain('sdk/overview');
  });

  it('GET /api/handbook/<id with slash> returns the page', async () => {
    const res = await backend.app.inject({ method: 'GET', url: '/api/handbook/sdk/date' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { page: { id: string; markdown: string } };
    expect(body.page.id).toBe('sdk/date');
    expect(body.page.markdown).toContain("'2025-12-01'");
  });

  it('unknown id → 404', async () => {
    const res = await backend.app.inject({ method: 'GET', url: '/api/handbook/nope/page' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Handbook page not found' });
  });
});
