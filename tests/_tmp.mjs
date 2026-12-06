import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ROOT = resolve('.test-tmp');

export async function makeTemp(prefix) {
  await mkdir(ROOT, { recursive: true });
  return mkdtemp(join(ROOT, prefix + '-'));
}

export async function removeTemp() {
  const { rm } = await import('node:fs/promises');
  await rm(ROOT, { recursive: true, force: true });
}
