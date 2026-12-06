import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { start } from '../miniapp/node/server.mjs';
import { makeTemp } from './_tmp.mjs';

function ctx(dataDir, port) {
  return { pluginRoot: process.cwd(), dataDir, listen:{host:'127.0.0.1',port}, signal:new AbortController().signal, logger:{info(){},warn(){},error(){}} };
}
async function freePort() { const {createServer}=await import('node:http'); return new Promise(r=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}); }

test('工具缺失：capabilities 返回 false，且页面含可见提示文案', async (t) => {
  const savedF = process.env.AVM_FFMPEG, savedP = process.env.AVM_FFPROBE;
  process.env.AVM_FFMPEG = 'avm-missing-ffmpeg-binary';
  process.env.AVM_FFPROBE = 'avm-missing-ffprobe-binary';
  const dataDir = await makeTemp('avm-cap-missing');
  const port = await freePort();
  const life = await start(ctx(dataDir, port));
  t.after(async () => {
    await life.dispose();
    await rm(dataDir,{recursive:true,force:true});
    if (savedF === undefined) delete process.env.AVM_FFMPEG; else process.env.AVM_FFMPEG = savedF;
    if (savedP === undefined) delete process.env.AVM_FFPROBE; else process.env.AVM_FFPROBE = savedP;
  });
  const caps = await (await fetch('http://127.0.0.1:'+port+'/api/capabilities')).json();
  assert.equal(caps.ffmpeg, false);
  assert.equal(caps.ffprobe, false);
  const page = await (await fetch('http://127.0.0.1:'+port+'/mashup')).text();
  assert.match(page, /id="tool-status"/);
  const appjs = await (await fetch('http://127.0.0.1:'+port+'/app.js')).text();
  assert.match(appjs, /未找到 ffmpeg\/ffprobe，请安装或设置 AVM_FFMPEG \/ AVM_FFPROBE/);
});

test('工具正常：capabilities 返回 true', async (t) => {
  const savedF = process.env.AVM_FFMPEG, savedP = process.env.AVM_FFPROBE;
  delete process.env.AVM_FFMPEG; delete process.env.AVM_FFPROBE;
  const dataDir = await makeTemp('avm-cap-ok');
  const port = await freePort();
  const life = await start(ctx(dataDir, port));
  t.after(async () => {
    await life.dispose();
    await rm(dataDir,{recursive:true,force:true});
    if (savedF !== undefined) process.env.AVM_FFMPEG = savedF;
    if (savedP !== undefined) process.env.AVM_FFPROBE = savedP;
  });
  const caps = await (await fetch('http://127.0.0.1:'+port+'/api/capabilities')).json();
  assert.equal(caps.ffmpeg, true);
  assert.equal(caps.ffprobe, true);
});
