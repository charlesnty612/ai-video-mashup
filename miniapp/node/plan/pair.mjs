export function buildPairs(scan, plan) {
  const pairs = [];
  if (plan.pairing === 'explicit') {
    for (let i = 0; i < plan.sequences.length && pairs.length < plan.maxOutputs; i++) {
      const seq = plan.sequences[i];
      for (const c of seq) {
        if (!(scan.groups[c.group] || []).includes(c.file)) {
          throw new Error('序列 ' + (i + 1) + ' 引用了不存在的素材：' + c.group + '/' + c.file);
        }
      }
      pairs.push({ index: pairs.length, clips: seq.map((c) => ({ group: c.group, file: c.file })) });
    }
    return pairs;
  }
  const groups = plan.groups;
  const counts = groups.map((g) => (scan.groups[g] || []).length);
  const n = Math.min(Math.min(...counts), plan.maxOutputs);
  for (let i = 0; i < n; i++) {
    pairs.push({ index: i, clips: groups.map((g) => ({ group: g, file: scan.groups[g][i] })) });
  }
  return pairs;
}
