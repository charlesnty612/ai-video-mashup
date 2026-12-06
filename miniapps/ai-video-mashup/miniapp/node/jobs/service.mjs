import { randomUUID } from 'node:crypto';
import { summarizeOutputs } from './summary.mjs';

const TERMINAL = new Set(['done', 'failed', 'interrupted']);
const ACTIVE = new Set(['queued', 'scanning', 'planning', 'rendering']);

function now() { return new Date().toISOString(); }

function sanitize(err) {
  let msg = err && err.message ? String(err.message) : '未知错误';
  msg = msg.replace(/[A-Za-z]:[\\\/][^\s"'<>|]*/g, '<path>');
  msg = msg.replace(/(^|[\s=:])\/[^\s"'<>|]+/g, '$1<path>');
  return msg.slice(0, 300);
}

export class JobService {
  constructor({ store, pipeline, logger, dataDir }) {
    this.store = store;
    this.pipeline = pipeline;
    this.logger = logger || { info(){}, warn(){}, error(){} };
    this.dataDir = dataDir;
    this.active = new Map();
    this.running = new Map();
    this.jobs = new Map();
    this.disposed = false;
  }

  async start() {
    const jobs = await this.store.list();
    for (const job of jobs) {
      if (!TERMINAL.has(job.state)) {
        Object.assign(job, {
          state: 'interrupted', cancelRequested: true,
          message: '宿主停止，任务已中断；可续跑。', updatedAt: now()
        });
        await this.store.save(job);
      }
      this.jobs.set(job.jobId, job);
    }
  }

  list() {
    return [...this.jobs.values()].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  get(jobId) { return this.jobs.get(jobId) || null; }

  async create({ root, plan }) {
    const jobId = randomUUID();
    const job = {
      jobId, state: 'queued', progress: 0, message: '已排队',
      createdAt: now(), updatedAt: now(),
      root, plan, scan: null, pairs: null, outputs: [],
      cancelRequested: false
    };
    await this.store.save(job);
    this.jobs.set(jobId, job);
    const p = this.run(job);
    this.running.set(jobId, p);
    void p.finally(() => { if (this.running.get(jobId) === p) this.running.delete(jobId); });
    return job;
  }

  async run(job) {
    const ctrl = { children: new Set(), cancelled: Boolean(job.cancelRequested) };
    this.active.set(job.jobId, ctrl);
    const ctx = {
      jobId: job.jobId,
      dataDir: this.dataDir,
      isCancelled: () => ctrl.cancelled || this.disposed,
      registerChild: (child) => {
        ctrl.children.add(child);
        child.once('exit', () => ctrl.children.delete(child));
      },
      update: async (patch) => {
        if (this.disposed) return;
        Object.assign(job, patch);
        job.updatedAt = now();
        await this.store.save(job);
      },
      log: (code, fields) => this.logger.info(code, fields || {})
    };
    try {
      await this.pipeline(job, ctx);
      if (!ctx.isCancelled()) {
        const summary = summarizeOutputs(job.outputs);
        await ctx.update({ state: 'done', progress: 1, result: summary.result, message: summary.message });
      }
    } catch (err) {
      if (ctx.isCancelled()) {
        await ctx.update({ state: 'interrupted', message: '已中断' });
      } else {
        this.logger.error('mashup.job.failed', { code: 'pipeline_error' });
        const allFailed = Array.isArray(job.outputs) && job.outputs.length > 0 && job.outputs.every((o) => o && o.ok !== true);
        await ctx.update({ state: 'failed', ...(allFailed ? { result: 'all_failed' } : {}), message: sanitize(err) });
      }
    } finally {
      if (this.active.get(job.jobId) === ctrl) this.active.delete(job.jobId);
    }
  }

  async cancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (!ACTIVE.has(job.state)) return job;
    const ctrl = this.active.get(jobId);
    if (ctrl) {
      ctrl.cancelled = true;
      for (const child of ctrl.children) { try { child.kill(); } catch {} }
    }
    Object.assign(job, { cancelRequested: true, state: 'interrupted', message: '用户中断', updatedAt: now() });
    await this.store.save(job);
    return job;
  }

  async resume(jobId) {
    const job = this.jobs.get(jobId);
    if (!job || !TERMINAL.has(job.state) || job.state === 'done') return null;
    // 旧 run 被 cancel 后可能仍在收尾；等它彻底结束再起新 run，
    // 否则新旧 run 共享同一个 job 对象，旧 run 的 state/outputs 会覆盖续跑结果。
    const old = this.running.get(jobId);
    if (old) { try { await old; } catch {} }
    Object.assign(job, {
      cancelRequested: false, state: 'queued', progress: 0,
      message: '续跑中', updatedAt: now()
    });
    await this.store.save(job);
    const p = this.run(job);
    this.running.set(jobId, p);
    void p.finally(() => { if (this.running.get(jobId) === p) this.running.delete(jobId); });
    return job;
  }

  async dispose() {
    this.disposed = true;
    for (const [jobId, ctrl] of this.active) {
      ctrl.cancelled = true;
      for (const child of ctrl.children) { try { child.kill(); } catch {} }
      const job = this.jobs.get(jobId);
      if (job && ACTIVE.has(job.state)) {
        Object.assign(job, {
          state: 'interrupted', cancelRequested: true,
          message: '宿主停止，任务已中断；可续跑。', updatedAt: now()
        });
        await this.store.save(job);
      }
    }
    this.active.clear();
  }
}
