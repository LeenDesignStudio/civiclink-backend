import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ValidationError } from '../../lib/errors.js';
import { CmsPublisher } from './cms.publish.js';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('CmsPublisher', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('writes an uploaded image into the web checkout', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cms-'));
    dirs.push(dir);
    const publisher = new CmsPublisher({
      webDir: () => dir,
      processName: () => 'civic',
      run: () => Promise.resolve(),
    });
    const url = await publisher.saveImage(PNG);
    expect(url).toMatch(/^\/cms\/.+\.png$/);
    const name = url.slice('/cms/'.length);
    const bytes = await readFile(path.join(dir, 'public', 'cms', name));
    expect(bytes[0]).toBe(0x89);
  });

  it('rejects a file that is not an image', async () => {
    const publisher = new CmsPublisher({
      webDir: () => path.resolve('/tmp/civic-web'),
      processName: () => 'civic',
      run: () => Promise.resolve(),
    });
    await expect(publisher.saveImage('data:text/plain;base64,aGVsbG8=')).rejects.toBeInstanceOf(ValidationError);
  });

  it('builds the web checkout and restarts its process', async () => {
    const calls: string[] = [];
    const publisher = new CmsPublisher({
      webDir: () => '/var/www/civiclink-web',
      processName: () => 'civic',
      run: (command, args) => {
        calls.push(`${command} ${args.join(' ')}`);
        return Promise.resolve();
      },
    });
    expect(publisher.startDeploy().status).toBe('RUNNING');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(publisher.deployStatus()).toEqual({ status: 'SUCCEEDED', message: null });
    expect(calls).toEqual(['npm run build', 'pm2 restart civic']);
  });

  it('refuses a deploy when this server has no web checkout configured', () => {
    const publisher = new CmsPublisher({
      webDir: () => null,
      processName: () => 'civic',
      run: () => Promise.resolve(),
    });
    expect(() => publisher.startDeploy()).toThrow(ValidationError);
  });
});
