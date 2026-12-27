import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join, delimiter } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolveLatest } from '../src/resolve.js';
import { Proxy } from '../src/proxy.js';

test('disconnect cancels a blocked package resolver and waits for owned processes to stop', async t => {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync(resolve('.tmp/resolve-cancel-'));
  const pidsFile = join(root, 'pids.json');
  const script = join(root, 'blocked.cjs');
  writeFileSync(script, `const fs=require('node:fs');const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});fs.writeFileSync(${JSON.stringify(pidsFile)},JSON.stringify([process.pid,process.ppid,c.pid]));setInterval(()=>{},1000);`);
  if (process.platform === 'win32') writeFileSync(join(root, 'npx.cmd'), `@echo off\r\n"${process.execPath}" "${script}"\r\n`);
  else writeFileSync(join(root, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`, { mode: 0o700 });
  const priorPath = process.env.PATH;
  process.env.PATH = root + delimiter + priorPath;
  t.after(() => { process.env.PATH = priorPath; });
  const proxy = new Proxy({ role: 'worker', target: signal => resolveLatest('@colbymchenry/codegraph', { signal }) });
  const start = proxy.ensureStarted(true);
  const rejected = assert.rejects(start, /cancelled/);
  t.after(() => proxy.close());
  for (let attempt = 0; attempt < 200 && !existsSync(pidsFile); attempt++) await sleep(25);
  assert.ok(existsSync(pidsFile), 'The resolver must actually be running before cancellation');
  const pids = JSON.parse(readFileSync(pidsFile, 'utf8'));
  const began = Date.now();
  await proxy.close(); await rejected;
  assert.ok(Date.now() - began < 10000, 'Cancellation must not wait for the startup deadline');
  for (const pid of pids) {
    let alive = true;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { process.kill(pid, 0); } catch { alive = false; break; }
      await sleep(25);
    }
    assert.equal(alive, false, `Resolver descendant survived cancellation: ${pid}`);
  }
});
