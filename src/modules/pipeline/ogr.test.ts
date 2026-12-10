import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedRemoteZip, ogrArguments } from './ogr.js';

const dirs: string[] = [];
async function scratch(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ogr-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('national file cache', () => {
  it('reuses a fresh cached copy without downloading', async () => {
    const dir = await scratch();
    await writeFile(path.join(dir, 'tl_2025_us_zcta520.zip'), 'zip');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await expect(
      cachedRemoteZip('https://www2.census.gov/x/tl_2025_us_zcta520.zip', dir),
    ).resolves.toBe(path.join(dir, 'tl_2025_us_zcta520.zip'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('downloads a missing or stale copy once', async () => {
    const dir = await scratch();
    const file = path.join(dir, 'tl_2025_us_zcta520.zip');
    await writeFile(file, 'old');
    const old = new Date(Date.now() - 40 * 24 * 60 * 60_000);
    await utimes(file, old, old);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('new'))),
    );
    await expect(
      cachedRemoteZip('https://www2.census.gov/x/tl_2025_us_zcta520.zip', dir),
    ).resolves.toBe(file);
    const { readFile } = await import('node:fs/promises');
    expect(await readFile(file, 'utf8')).toBe('new');
  });

  it('falls back to remote reading when the download fails or the name is odd', async () => {
    const dir = await scratch();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('no', { status: 503 }))),
    );
    await expect(
      cachedRemoteZip('https://www2.census.gov/x/tl_2025_us_zcta520.zip', dir),
    ).resolves.toBeNull();
    await expect(cachedRemoteZip('https://www2.census.gov/x/../evil', dir)).resolves.toBeNull();
  });

  it('reads a cached copy from disk rather than over HTTP', () => {
    const args = ogrArguments({
      zipPath: '/cache/z.zip',
      outPath: '/o.geojson',
      shapefile: 'z.shp',
    });
    expect(args.at(-1)).toBe('/vsizip//cache/z.zip/z.shp');
  });
});
