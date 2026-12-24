import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { ulid } from '../../lib/ulid.js';

const MAX_IMAGE_BYTES = 1_500_000;
const PROCESS_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;

const IMAGE_TYPES: Record<string, { ext: string; magic: (bytes: Buffer) => boolean }> = {
  'image/jpeg': { ext: 'jpg', magic: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  'image/png': {
    ext: 'png',
    magic: (bytes) => bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
  },
  'image/gif': { ext: 'gif', magic: (bytes) => bytes.toString('ascii', 0, 4) === 'GIF8' },
  'image/webp': {
    ext: 'webp',
    magic: (bytes) => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
  },
};

export interface DeployState {
  status: 'IDLE' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  message: string | null;
}

export interface SiteTarget {
  webDir(): string | null;
  processName(): string;
  run(command: string, args: string[], cwd: string): Promise<void>;
}

export function runProcess(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, env: process.env });
    let errorText = '';
    child.stderr.on('data', (chunk: Buffer) => {
      errorText = `${errorText}${chunk.toString()}`.slice(-400);
    });
    child.on('error', () => reject(new Error('spawn')));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(errorText.trim() || 'exit'));
    });
  });
}

export class CmsPublisher {
  private state: DeployState = { status: 'IDLE', message: null };

  constructor(private readonly target: SiteTarget) {}

  deployStatus(): DeployState {
    return this.state;
  }

  async saveImage(dataUrl: string): Promise<string> {
    const dir = this.directory();
    const parsed = parseImage(dataUrl);
    const name = `${ulid()}.${parsed.ext}`;
    const folder = path.resolve(dir, 'public', 'cms');
    await mkdir(folder, { recursive: true });
    const file = path.resolve(folder, name);
    if (file !== path.join(folder, name)) throw new ValidationError('The image could not be stored.');
    await writeFile(file, parsed.bytes);
    return `/cms/${name}`;
  }

  startDeploy(): DeployState {
    const dir = this.directory();
    const processName = this.target.processName();
    if (!PROCESS_NAME.test(processName)) {
      throw new ValidationError('WEB_PROCESS_NAME must be the site process name.');
    }
    if (this.state.status === 'RUNNING') return this.state;
    this.state = { status: 'RUNNING', message: null };
    void this.build(dir, processName);
    return this.state;
  }

  private directory(): string {
    const dir = this.target.webDir();
    if (!dir || !path.isAbsolute(dir)) {
      throw new ValidationError('Set WEB_APP_DIR to the web checkout on this server.');
    }
    return dir;
  }

  private async build(dir: string, processName: string): Promise<void> {
    try {
      await this.target.run('npm', ['run', 'build'], dir);
      await this.target.run('pm2', ['restart', processName], dir);
      this.state = { status: 'SUCCEEDED', message: null };
    } catch (err) {
      logger.warn({ err }, 'site deploy failed');
      this.state = { status: 'FAILED', message: 'The site build did not finish. Check the server log.' };
    }
  }
}

export function parseImage(dataUrl: string): { ext: string; bytes: Buffer } {
  const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  const type = match?.[1];
  const payload = match?.[2];
  const spec = type ? IMAGE_TYPES[type] : undefined;
  if (!spec || !payload) throw new ValidationError('Upload a JPEG, PNG, GIF, or WebP image.');
  const bytes = Buffer.from(payload.replace(/\s/g, ''), 'base64');
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || !spec.magic(bytes)) {
    throw new ValidationError('Upload a JPEG, PNG, GIF, or WebP image under 1.5 MB.');
  }
  return { ext: spec.ext, bytes };
}
