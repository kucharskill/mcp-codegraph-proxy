import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { connectionClosedMessage } from '../src/proxy.js';

const modes = ['direct', ...(process.env.CG_PROXY_LAZY_BINARY ? ['lazy'] : [])];
for (const mode of modes) {
  async function peer(t, retention = 5000) {
    mkdirSync('.tmp', { recursive: true });
    const root = mkdtempSync(resolve('.tmp/sdk-recovery-'));
    const options = { cwd: root, directory: join(root, 'cache'), starts: join(root, 'starts'), worker: true, ttl: 0, retention };
    const args = [resolve('test/cache-runner.js'), JSON.stringify(options)];
    const transport = new StdioClientTransport({
      command: mode === 'lazy' ? resolve(process.env.CG_PROXY_LAZY_BINARY) : process.execPath,
      args: mode === 'lazy' ? ['--cache-dir', join(root, 'lazy-cache'), '--cache-ttl-ms', '0', '--idle-ms', '250', '--', process.execPath, ...args] : args,
      stderr: 'pipe',
    });
    let errors = ''; transport.stderr.on('data', data => { errors += data; });
    const client = new Client({ name: 'recovery-sdk-test', version: '1' });
    t.after(() => client.close());
    await client.connect(transport, { timeout: 10000 });
    await client.listTools({}, { timeout: 10000 });
    const call = args => client.callTool({ name: 'fixture_echo', arguments: args }, undefined, { timeout: 10000 });
    const starts = () => readFileSync(options.starts, 'utf8').trim().split('\n').length;
    return { client, call, starts, errors: () => errors };
  }

  test(`SDK ${mode}: interrupted call returns one actionable tool error and the next call reconnects`, async t => {
    const p = await peer(t);
    const failed = await p.call({ crash: true });
    assert.equal(failed.isError, true, p.errors());
    assert.equal(failed.content[0].text, connectionClosedMessage);
    const starts = p.starts(); await sleep(50); assert.equal(p.starts(), starts, 'No automatic operation replay');
    const next = await p.call({ recovered: true });
    assert.ok(!next.isError, JSON.stringify(next));
    assert.equal(JSON.parse(next.content[0].text).recovered, true);
    assert.ok(p.starts() > starts);
  });

  test(`SDK ${mode}: a completed response stays successful when its backend closes`, async t => {
    const p = await peer(t);
    const completed = await p.call({ closeAfterReply: true, replyBytes: 262144 });
    assert.ok(!completed.isError);
    assert.equal(completed.content[0].text, 'x'.repeat(262144));
    let next = await p.call({ afterNormalClose: true });
    // EOF can race a new request after a successful response. Only that new
    // request may fail; the completed result above must never be rewritten.
    if (next.isError) {
      assert.equal(next.content[0].text, connectionClosedMessage);
      next = await p.call({ afterReportedClose: true });
    }
    assert.ok(!next.isError, JSON.stringify(next));
    assert.ok(JSON.parse(next.content[0].text).afterNormalClose || JSON.parse(next.content[0].text).afterReportedClose);
    assert.equal(p.errors().includes(connectionClosedMessage), false);
  });

  test(`SDK ${mode}: active work survives idle expiry and later work can restart`, async t => {
    const p = await peer(t, 150);
    const completed = await p.call({ delay: 650 });
    assert.ok(!completed.isError, JSON.stringify(completed));
    assert.equal(completed.content[0].text, 'done');
    const starts = p.starts(); await sleep(400);
    const next = await p.call({ afterIdle: true });
    assert.ok(!next.isError, JSON.stringify(next));
    assert.ok(p.starts() > starts, 'An idle executor is replaced on demand');
  });
}
