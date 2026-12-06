// 顶层任务结果表述：区分全部成功 / 部分成功 / 全部失败。
// 逐条 ok/error 记录不变；仅新增顶层 result 字段与可读 message。
export function summarizeOutputs(outputs) {
  const list = Array.isArray(outputs) ? outputs : [];
  const ok = list.filter((o) => o && o.ok === true).length;
  const total = list.length;
  if (total === 0) return { result: null, message: '完成' };
  if (ok === total) return { result: 'all_ok', message: '全部成功 ' + ok + '/' + total + ' 条' };
  if (ok === 0) return { result: 'all_failed', message: '全部失败 0/' + total + ' 条' };
  return { result: 'partial', message: '部分成功 ' + ok + '/' + total + ' 条（失败 ' + (total - ok) + ' 条）' };
}
