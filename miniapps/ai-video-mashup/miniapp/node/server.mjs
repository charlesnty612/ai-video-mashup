import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve, sep } from 'node:path';
import { JobStore } from './jobs/store.mjs';
import { JobService } from './jobs/service.mjs';
import { createPipeline } from './pipeline.mjs';
import { detectBinaries } from './render/ffmpeg.mjs';
import { assistPlan } from './agent/assist.mjs';

const SAFE_FILE = /^[A-Za-z0-9._-]{1,120}$/;
const STATIC = {
  '/styles.css': ['miniapp/client/styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['miniapp/client/app.js', 'text/javascript; charset=utf-8'],
};

export async function start(context) {
  const store = new JobStore(context.dataDir);
  const pipeline = createPipeline({ pluginRoot: context.pluginRoot, dataDir: context.dataDir, logger: context.logger });
  const service = new JobService({ store, pipeline, logger: context.logger, dataDir: context.dataDir });
  await service.start();

  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const capabilities = await detectBinaries(context.pluginRoot);

  const server = createServer((request, response) => {
    handle(request, response, { clientEntry, service, context, capabilities }).catch((err) => {
      context.logger.error('mashup.request.failed', { code: 'internal_error' });
      if (!response.headersSent) json(response, 500, { error: 'internal_error' });
      else response.end();
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    try { await service.dispose(); } catch {}
    await close(server);
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function handle(request, response, deps) {
  const { clientEntry, service, context, capabilities } = deps;
  const url = new URL(request.url || '/', 'http://miniapp.local');
  const path = url.pathname;
  const method = request.method;

  if (method === 'GET' && path === '/mashup') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(clientEntry);
    return;
  }
  if (method === 'GET' && STATIC[path]) {
    const [rel, type] = STATIC[path];
    const body = await readFile(join(context.pluginRoot, rel));
    response.writeHead(200, { 'content-type': type });
    response.end(body);
    return;
  }
  if (method === 'POST' && path === '/api/plan/assist') {
    const body = await readJson(request);
    if (!body || typeof body.root !== 'string' || !body.root.trim()) {
      json(response, 400, { error: 'root_required' }); return;
    }
    if (!Object.prototype.hasOwnProperty.call(body, 'planRaw')) {
      json(response, 400, { error: 'plan_required' }); return;
    }
    const result = await assistPlan({ context, root: body.root.trim(), planRaw: body.planRaw });
    const status = (result.reason === 'unavailable' || result.reason === 'no_agent') ? 503 : 200;
    json(response, status, result);
    return;
  }
  if (method === 'GET' && path === '/api/capabilities') {
    json(response, 200, capabilities);
    return;
  }
  if (method === 'GET' && path === '/api/jobs') {
    json(response, 200, { jobs: service.list() });
    return;
  }
  if (method === 'POST' && path === '/api/jobs') {
    const body = await readJson(request);
    if (!body || typeof body.root !== 'string' || !body.root.trim()) {
      json(response, 400, { error: 'root_required' }); return;
    }
    if (!body.plan || typeof body.plan !== 'object' || Array.isArray(body.plan)) {
      json(response, 400, { error: 'plan_required' }); return;
    }
    const job = await service.create({ root: body.root.trim(), plan: body.plan });
    json(response, 201, { jobId: job.jobId, state: job.state });
    return;
  }

  const jobMatch = path.match(/^\/api\/jobs\/([A-Za-z0-9_-]{1,64})$/);
  if (jobMatch) {
    const id = jobMatch[1];
    if (method === 'GET') {
      const job = service.get(id);
      if (!job) { json(response, 404, { error: 'not_found' }); return; }
      json(response, 200, job);
      return;
    }
  }
  const actionMatch = path.match(/^\/api\/jobs\/([A-Za-z0-9_-]{1,64})\/(cancel|resume)$/);
  if (actionMatch && method === 'POST') {
    const job = actionMatch[2] === 'cancel'
      ? await service.cancel(actionMatch[1])
      : await service.resume(actionMatch[1]);
    if (!job) { json(response, 404, { error: 'not_found_or_busy' }); return; }
    json(response, 200, job);
    return;
  }
  const outputMatch = path.match(/^\/api\/jobs\/([A-Za-z0-9_-]{1,64})\/outputs\/(\d+)$/);
  if (outputMatch && method === 'GET') {
    const job = service.get(outputMatch[1]);
    if (!job) { json(response, 404, { error: 'not_found' }); return; }
    const index = Number(outputMatch[2]);
    const out = Array.isArray(job.outputs) ? job.outputs.find((o) => o.index === index) : null;
    if (!out || out.ok !== true || typeof out.file !== 'string' || !SAFE_FILE.test(out.file)) {
      json(response, 404, { error: 'output_not_found' }); return;
    }
    const file = join(context.dataDir, 'jobs', outputMatch[1], 'outputs', out.file);
    const safeRoot = resolve(context.dataDir, 'jobs', outputMatch[1], 'outputs') + sep;
    if (!resolve(file).startsWith(safeRoot)) { json(response, 400, { error: 'bad_path' }); return; }
    try {
      const info = await stat(file);
      if (!info.isFile()) { json(response, 404, { error: 'output_not_found' }); return; }
      response.writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': info.size,
        'content-disposition': 'inline; filename="' + basename(out.file) + '"'
      });
      const { createReadStream } = await import('node:fs');
      createReadStream(file).pipe(response);
    } catch { json(response, 404, { error: 'output_not_found' }); }
    return;
  }

  json(response, 404, { error: 'not_found' });
}

function json(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return null; }
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => { server.off('error', onError); resolve(); });
  });
}
function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}
