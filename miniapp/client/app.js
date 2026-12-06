const $ = (id) => document.getElementById(id);
const rootInput = $('root');
const planInput = $('plan');
const form = $('job-form');
const formError = $('form-error');
const submitBtn = $('submit');
const jobsBody = $('jobs-body');
const outputsBody = $('outputs-body');
const selectedLabel = $('selected-job');
const listStatus = $('list-status');
const toolStatus = $('tool-status');
const aiFixBtn = $('ai-fix');
const aiResult = $('ai-result');

const SAMPLE = JSON.stringify({
  version: 1,
  output: { width: 1080, height: 1920, fps: 30, format: 'mp4' },
  groups: ['intro', 'body', 'outro'],
  pairing: 'index',
  transition: { type: 'xfade', name: 'fade', durationSec: 0.4 },
  audio: { bgm: null, keepOriginal: true },
  subtitles: { enabled: false, items: [] },
  maxOutputs: 20
}, null, 2);

let selectedJobId = null;
let timer = null;

function showError(message) {
  formError.textContent = message || '';
  formError.hidden = !message;
  if (message) aiFixBtn.hidden = false;
}

function statusText(state, job) {
  if (state === 'done') {
    const r = job && job.result;
    if (r === 'all_ok') return '全部成功';
    if (r === 'partial') return '部分成功';
    if (r === 'all_failed') return '全部失败';
    return '完成';
  }
  const map = { queued:'排队中', scanning:'扫描中', planning:'编排中', rendering:'渲染中', done:'完成', failed:'失败', interrupted:'已中断' };
  return map[state] || state;
}

async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || ('请求失败: ' + res.status));
  return body;
}

function renderJobs(jobs) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    jobsBody.innerHTML = '<tr><td colspan="5" class="empty">暂无任务</td></tr>';
    return;
  }
  jobsBody.innerHTML = jobs.map((j) => {
    const pct = Math.max(0, Math.min(100, Math.round((j.progress || 0) * 100)));
    const active = j.state === 'queued' || j.state === 'scanning' || j.state === 'planning' || j.state === 'rendering';
    const canCancel = active;
    const canResume = j.state === 'interrupted' || j.state === 'failed';
    const id = String(j.jobId);
    const short = id.length > 12 ? id.slice(0, 12) : id;
    return '<tr data-id="' + escapeAttr(id) + '" class="' + (id === selectedJobId ? 'row-selected' : '') + '">' +
      '<td><code>' + escapeHtml(short) + '</code></td>' +
      '<td><span class="badge ' + escapeAttr(j.state) + '">' + escapeHtml(statusText(j.state, j)) + '</span></td>' +
      '<td><div class="progress"><div class="bar"><span style="width:' + pct + '%"></span></div><span>' + pct + '%</span></div></td>' +
      '<td>' + escapeHtml(j.message || '—') + '</td>' +
      '<td>' +
        (canCancel ? '<button type="button" class="btn btn-danger" data-action="cancel" data-id="' + escapeAttr(id) + '">中断</button> ' : '') +
        (canResume ? '<button type="button" class="btn btn-secondary" data-action="resume" data-id="' + escapeAttr(id) + '">续跑</button> ' : '') +
        '<button type="button" class="btn btn-secondary" data-action="select" data-id="' + escapeAttr(id) + '">成片</button>' +
      '</td></tr>';
  }).join('');
}

function renderOutputs(job) {
  if (!job || !Array.isArray(job.outputs) || job.outputs.length === 0) {
    outputsBody.innerHTML = '<tr><td colspan="5" class="empty">暂无成片</td></tr>';
    selectedLabel.textContent = job ? ('任务 ' + job.jobId + '（' + statusText(job.state, job) + '）') : '选择一个任务查看成片。';
    return;
  }
  selectedLabel.textContent = '任务 ' + job.jobId + '（' + statusText(job.state, job) + '）';
  outputsBody.innerHTML = job.outputs.map((o) => {
    const clips = Array.isArray(o.clips) ? o.clips.map((c) => c.group + '/' + c.file).join(' → ') : '—';
    const ok = o.ok === true;
    const link = ok && o.file
      ? '<a href="/api/jobs/' + encodeURIComponent(job.jobId) + '/outputs/' + o.index + '" target="_blank" rel="noopener">下载</a>'
      : '—';
    const dur = typeof o.durationSec === 'number' ? o.durationSec.toFixed(2) + 's' : '—';
    const res = ok ? '<span class="ok">成功</span>' : '<span class="err">' + escapeHtml(o.error || '失败') + '</span>';
    return '<tr><td>' + o.index + '</td><td>' + escapeHtml(clips) + '</td><td>' + link + '</td><td>' + dur + '</td><td>' + res + '</td></tr>';
  }).join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

async function refresh() {
  try {
    const data = await api('/api/jobs');
    const jobs = data.jobs || [];
    renderJobs(jobs);
    if (selectedJobId) {
      const found = jobs.find((j) => String(j.jobId) === selectedJobId);
      if (found) renderOutputs(found);
    }
    listStatus.textContent = '共 ' + jobs.length + ' 个任务';
    const failedValidation = jobs.find((j) => j.state === 'failed' && /编排校验失败|素材扫描失败/.test(j.message || ''));
    if (failedValidation) aiFixBtn.hidden = false;
  } catch (e) {
    listStatus.textContent = '刷新失败：' + e.message;
  }
}

async function checkTools() {
  try {
    const caps = await api('/api/capabilities');
    if (caps.ffmpeg !== true || caps.ffprobe !== true) {
      toolStatus.textContent = '未找到 ffmpeg/ffprobe，请安装或设置 AVM_FFMPEG / AVM_FFPROBE';
      toolStatus.hidden = false;
      submitBtn.disabled = true;
    } else {
      toolStatus.textContent = '';
      toolStatus.hidden = true;
    }
  } catch (err) {
    toolStatus.textContent = '无法检测 ffmpeg/ffprobe：' + err.message;
    toolStatus.hidden = false;
  }
}

function renderAssistResult(data) {
  if (!data) { aiResult.hidden = true; aiResult.innerHTML = ''; return; }
  aiResult.hidden = false;
  const parts = [];
  if (data.ok) {
    parts.push('<h3>AI 已给出修正，请核对后自行点「生成成片」</h3>');
    parts.push('<p>AI 只看文件名和数量，看不到画面内容。</p>');
    if (Array.isArray(data.changes) && data.changes.length) {
      parts.push('<ul>');
      for (const ch of data.changes) {
        parts.push('<li><code>' + escapeHtml(ch.path || '—') + '</code>：' + escapeHtml(ch.from || '—') + ' → ' + escapeHtml(ch.to || '—') + '（' + escapeHtml(ch.reason || '未说明') + '）</li>');
      }
      parts.push('</ul>');
    } else {
      parts.push('<p>未返回逐条改动说明，请自行核对编排。</p>');
    }
    for (const w of (data.warnings || [])) parts.push('<p class="warn">' + escapeHtml(w) + '</p>');
  } else {
    parts.push('<h3>AI 纠偏未完成</h3>');
    parts.push('<p class="warn">' + escapeHtml(data.reason || 'unknown') + '：' + escapeHtml((data.warnings || []).join('；') || (data.errors || []).join('；') || '未提供原因') + '</p>');
    parts.push('<p>规则校验结果照常显示，原编排未被修改。</p>');
  }
  aiResult.innerHTML = parts.join('');
}

async function assist() {
  aiResult.hidden = false;
  aiResult.innerHTML = '<p>AI 正在检查编排，请稍候…</p>';
  const buttons = [$('ai-check'), aiFixBtn];
  for (const b of buttons) b.disabled = true;
  try {
    const res = await fetch('/api/plan/assist', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: rootInput.value.trim(), planRaw: planInput.value })
    });
    const data = await res.json().catch(() => ({}));
    renderAssistResult(data);
    if (data.ok && data.plan) {
      planInput.value = JSON.stringify(data.plan, null, 2);
      showError('');
    }
  } catch (err) {
    renderAssistResult({ ok: false, reason: 'network', warnings: [err.message] });
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

function schedule() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') void refresh();
  }, 1500);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('');
  submitBtn.disabled = true;
  try {
    const plan = JSON.parse(planInput.value);
    const created = await api('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: rootInput.value.trim(), plan })
    });
    selectedJobId = String(created.jobId);
    localStorage.setItem('mashup.selectedJobId', selectedJobId);
    await refresh();
  } catch (err) {
    showError(err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

$('sample').addEventListener('click', () => { planInput.value = SAMPLE; showError(''); aiResult.hidden = true; });
$('ai-check').addEventListener('click', () => void assist());
aiFixBtn.addEventListener('click', () => void assist());
$('refresh').addEventListener('click', () => void refresh());

jobsBody.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  const tr = e.target.closest('tr[data-id]');
  const id = btn ? btn.dataset.id : (tr ? tr.dataset.id : null);
  if (!id) return;
  const action = btn ? btn.dataset.action : 'select';
  if (action === 'select') {
    selectedJobId = id;
    localStorage.setItem('mashup.selectedJobId', id);
    try { renderOutputs(await api('/api/jobs/' + encodeURIComponent(id))); } catch (err) { listStatus.textContent = err.message; }
    await refresh();
    return;
  }
  try {
    await api('/api/jobs/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
    await refresh();
  } catch (err) {
    listStatus.textContent = action + ' 失败：' + err.message;
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    localStorage.setItem('mashup.selectedJobId', selectedJobId || '');
    if (timer) { clearInterval(timer); timer = null; }
  } else {
    selectedJobId = localStorage.getItem('mashup.selectedJobId') || null;
    void refresh();
    schedule();
  }
});

selectedJobId = localStorage.getItem('mashup.selectedJobId') || null;
void checkTools();
void refresh();
schedule();
