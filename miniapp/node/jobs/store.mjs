import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class JobStore {
  constructor(dataDir) {
    this.dir = join(dataDir, 'jobs');
    // 进度回调与状态更新会并发 save；固定 tmp 名互相踩踏导致 Windows rename EPERM。
    this._chain = Promise.resolve();
  }

  async init() {
    await mkdir(this.dir, { recursive: true });
  }

  async list() {
    await this.init();
    let names;
    try { names = await readdir(this.dir); } catch { return []; }
    const jobs = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const job = JSON.parse(await readFile(join(this.dir, name), 'utf8'));
        if (job && typeof job.jobId === 'string') jobs.push(job);
      } catch { /* 跳过损坏文件，不影响其它任务 */ }
    }
    jobs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return jobs;
  }

  async get(jobId) {
    if (!SAFE_ID.test(jobId)) return null;
    try {
      return JSON.parse(await readFile(join(this.dir, jobId + '.json'), 'utf8'));
    } catch { return null; }
  }

  async save(job) {
    await this.init();
    const target = join(this.dir, job.jobId + '.json');
    const tmp = join(this.dir, '.' + job.jobId + '.' + process.pid + '.' + randomUUID() + '.tmp');
    // 串行化：避免两个 save 同时写 tmp / 同时 rename，导致 EPERM/ENOENT。
    const task = this._chain.then(async () => {
      await writeFile(tmp, JSON.stringify(job, null, 2), 'utf8');
      await rename(tmp, target);
    });
    this._chain = task.catch(() => {});
    return task;
  }
}
