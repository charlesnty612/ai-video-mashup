import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.flv', '.avi', '.webm', '.m4v', '.ts']);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export async function scanMaterial(root, groups) {
  const result = { root, groups: {}, missingGroups: [], errors: [] };
  for (const group of groups) {
    const dir = join(root, group);
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      const files = entries
        .filter((e) => e.isFile() && VIDEO_EXT.has(e.name.slice(e.name.lastIndexOf('.')).toLowerCase()))
        .map((e) => e.name);
      files.sort(collator.compare);
      result.groups[group] = files;
      if (files.length === 0) result.errors.push('组 ' + group + ' 无可用素材');
    } catch {
      result.missingGroups.push(group);
      result.errors.push('组 ' + group + ' 目录不可读');
    }
  }
  return result;
}
