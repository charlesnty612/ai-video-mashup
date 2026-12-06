import { readFile } from 'node:fs/promises';
import { validatePlan } from '../miniapp/node/plan/validate.mjs';
import { scanMaterial } from '../miniapp/node/plan/scan.mjs';
import { buildPairs } from '../miniapp/node/plan/pair.mjs';

const args = process.argv.slice(2);
const get = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const root = get('--root');
const planPath = get('--plan');
if (!root || !planPath) {
  console.error('用法: node tools/plan-preview.mjs --root <素材根目录> --plan <plan.json>');
  process.exit(2);
}
const raw = JSON.parse(await readFile(planPath, 'utf8'));
const v = validatePlan(raw);
if (!v.ok) { console.error('编排校验失败：' + v.errors.join('；')); process.exit(1); }
const scan = await scanMaterial(root, v.value.groups);
if (scan.errors.length) { console.error('扫描失败：' + scan.errors.join('；')); process.exit(1); }
const pairs = buildPairs(scan, v.value);
console.log('配对计划（共 ' + pairs.length + ' 条成片）：');
for (const p of pairs) {
  console.log('  #' + p.index + ': ' + p.clips.map((c) => c.group + '/' + c.file).join(' → '));
}
