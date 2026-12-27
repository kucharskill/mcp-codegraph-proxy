import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startWorker } from '../src/inline-child.js';

test('a later resolved worker module is loaded without a worker process; older entries remain usable', async () => {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync(resolve('.tmp/worker-update-'));
  const cli = new URL('../src/cli.js', import.meta.url).href;
  const fixture = new URL('./fixture.js', import.meta.url);
  const entries = [];
  for (const version of ['1', '2']) {
    const entry = join(root, `version-${version}.mjs`);
    writeFileSync(entry, `import {createWorker as create} from ${JSON.stringify(cli)};export function createWorker(options){return create({...options,env:{...options.env,FIXTURE_VERSION:${JSON.stringify(version)}},target:async()=>({args:[${JSON.stringify(fileURLToPath(fixture))}],version:${JSON.stringify(version)}})})}`);
    entries.push([entry, version]);
  }
  const legacy = join(root, 'legacy.mjs');
  writeFileSync(legacy, `import {fileURLToPath} from 'node:url';import {resolve} from 'node:path';if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){process.env.FIXTURE_VERSION='legacy';await import(${JSON.stringify(fixture.href)})}`);
  entries.push([legacy, 'legacy']);
  for (const [entry, version] of entries) {
    let reply;
    const received = new Promise(resolve => { reply = resolve; });
    const child = await startWorker([entry, '--worker'], { cwd: root, onmessage: reply });
    try {
      child.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'worker-update-test', version: '1' } } });
      const response = await Promise.race([received, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Worker did not initialize')), 10000); timer.unref(); })]);
      assert.equal(response.result.serverInfo.version, version);
    } finally { await child.close(); }
  }
});
