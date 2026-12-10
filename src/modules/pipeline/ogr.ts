import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { UpstreamError, ValidationError } from '../../lib/errors.js';
import { BULK_CAP, type ZipConvertRequest } from './types.js';

export function ogrArguments(paths: {
  zipPath: string;
  outPath: string;
  shapefile?: string;
  where?: string;
  clipPath?: string;
  remoteUrl?: string;
}): string[] {
  const args = ['-f', 'GeoJSON', '-t_srs', 'EPSG:4326'];
  if (paths.where) args.push('-where', paths.where);
  if (paths.clipPath) args.push('-clipsrc', paths.clipPath);
  const local = paths.shapefile
    ? `/vsizip/${paths.zipPath}/${paths.shapefile}`
    : `/vsizip/${paths.zipPath}`;
  const source = paths.remoteUrl
    ? `/vsizip/vsicurl/${paths.remoteUrl}${paths.shapefile ? `/${paths.shapefile}` : ''}`
    : local;
  args.push(paths.outPath, source);
  return args;
}

export async function convertTigerZip(request: ZipConvertRequest): Promise<Uint8Array> {
  if (!request.remoteUrl && request.zip.byteLength > BULK_CAP)
    throw new ValidationError('Download exceeded the size cap.');
  const dir = await mkdtemp(path.join(tmpdir(), 'civiclink-tiger-'));
  try {
    const zipPath = path.join(dir, 'layer.zip');
    const outPath = path.join(dir, 'layer.geojson');
    if (!request.remoteUrl) await writeFile(zipPath, request.zip);
    let clipPath: string | undefined;
    if (request.clipGeoJson) {
      clipPath = path.join(dir, 'clip.geojson');
      await writeFile(clipPath, request.clipGeoJson);
    }
    // A national file read remotely is re-read in full for every state (minutes each), so it is
    // downloaded once into a shared cache and clipped from disk.
    const cached = request.remoteUrl ? await cachedRemoteZip(request.remoteUrl) : null;
    await runCommand(
      'ogr2ogr',
      ogrArguments({
        zipPath: cached ?? zipPath,
        outPath,
        ...(request.shapefile ? { shapefile: request.shapefile } : {}),
        ...(request.where ? { where: request.where } : {}),
        ...(clipPath ? { clipPath } : {}),
        ...(request.remoteUrl && !cached ? { remoteUrl: request.remoteUrl } : {}),
      }),
      request.layer,
    );
    return await readFile(outPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function runCommand(command: string, args: string[], layer: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // A stalled Census download must fail (and be retried by the next run) rather than hang.
    const child = spawn(command, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        GDAL_HTTP_TIMEOUT: '120',
        GDAL_HTTP_LOW_SPEED_TIME: '60',
        GDAL_HTTP_LOW_SPEED_LIMIT: '1024',
        GDAL_HTTP_MAX_RETRY: '3',
        GDAL_HTTP_RETRY_DELAY: '5',
      },
    });
    const killer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new UpstreamError(`ogr2ogr timed out for ${layer}.`));
    }, 20 * 60_000);
    child.on('close', () => clearTimeout(killer));
    const stderr: Buffer[] = [];
    let stderrBytes = 0;
    let settled = false;
    const fail = (err: UpstreamError) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes > 8192) return;
      stderr.push(chunk);
      stderrBytes += chunk.length;
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') fail(new UpstreamError('ogr2ogr is not on PATH.'));
      else fail(new UpstreamError(`ogr2ogr could not be started for ${layer}.`));
    });
    child.on('close', (code) => {
      if (code === 0) {
        if (!settled) {
          settled = true;
          resolve();
        }
        return;
      }
      fail(new UpstreamError(ogrFailure(layer, Buffer.concat(stderr).toString('utf8'))));
    });
  });
}

function ogrFailure(layer: string, stderr: string): string {
  const line = stderr
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(-2)
    .join(' ')
    .replace(/\/vsizip\/\S+/g, 'zip')
    .replace(/\/tmp\/\S+/g, 'tmp')
    .slice(0, 240);
  return line.length > 0 ? `ogr2ogr failed on ${layer}: ${line}` : `ogr2ogr failed on ${layer}.`;
}

const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const CACHE_DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

/**
 * Downloads a national Census file once and returns its path, reusing a copy under 30 days old.
 * Returns null when the download fails, so the caller falls back to reading it remotely.
 */
export async function cachedRemoteZip(
  url: string,
  dir = path.join(tmpdir(), 'civiclink-tiger-cache'),
): Promise<string | null> {
  const name = url.split('/').pop() ?? '';
  if (!/^[\w.-]+\.zip$/i.test(name)) return null;
  const target = path.join(dir, name);
  try {
    const info = await stat(target);
    if (info.size > 0 && Date.now() - info.mtimeMs < CACHE_MAX_AGE_MS) return target;
  } catch {
    // Not cached yet.
  }
  const partial = `${target}.${process.pid}.part`;
  try {
    await mkdir(dir, { recursive: true });
    const response = await fetch(url, { signal: AbortSignal.timeout(CACHE_DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok || !response.body) return null;
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      createWriteStream(partial),
    );
    await rename(partial, target);
    return target;
  } catch {
    await rm(partial, { force: true });
    return null;
  }
}
