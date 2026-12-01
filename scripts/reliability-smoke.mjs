import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolveLatest } from '../src/resolve.js';
import { runCommand } from '../src/run-command.js';
import { connectionClosedMessage } from '../src/proxy.js';

const entry = resolve(process.argv[2] ?? 'src/cli.js');
const lazy = process.env.CG_PROXY_LAZY_BINARY && resolve(process.env.CG_PROXY_LAZY_BINARY);
const upstream = await resolveLatest('@colbymchenry/codegraph');
mkdirSync('.tmp', { recursive: true });
const modes = ['direct', ...(lazy ? ['lazy'] : [])];
for (const mode of modes) for (const shutdown of ['close', 'idle']) {
  const project = mkdtempSync(resolve(`.tmp/reliability-${mode}-${shutdown}-`));
  const env = { ...process.env, CG_PROXY_RUNNER: process.env.CG_PROXY_RUNNER ?? 'local', CG_PROXY_DIAGNOSTICS: '1', CG_PROXY_DISCOVERY_CACHE_MS: '0', CG_PROXY_IDLE_MS: '600000', CG_PROXY_DISCOVERY_IDLE_MS: '600000', CODEGRAPH_TELEMETRY: '0', CODEGRAPH_DAEMON_IDLE_TIMEOUT_MS: '1000' };
  delete env.CODEGRAPH_NO_DAEMON;
  writeFileSync(join(project, 'sample.js'), 'export function greet(name) { return "Hello " + name; }\n');
  assert.equal(spawnSync('git', ['init', project], { windowsHide: true }).status, 0);
  const initialized = await runCommand([upstream.entry, 'init', '--yes', project], { cwd: project, env });
  assert.equal(initialized.exitCode, 0, initialized.stderr);
  const peers = [], ownedPids = new Set();
  function rememberProcesses() {
    for (const name of ['writer.pid', 'daemon.pid']) {
      try { const pid = JSON.parse(readFileSync(join(project, '.codegraph', name), 'utf8')).pid; if (pid > 0) ownedPids.add(pid); } catch {}
    }
    try { for (const match of readFileSync(join(project, '.codegraph', 'daemon.log'), 'utf8').matchAll(/\(pid (\d+),/g)) ownedPids.add(Number(match[1])); } catch {}
  }
  async function open(label) {
    const idle = label === 'owner' && shutdown === 'idle' ? '10000' : '600000';
    const args = [entry];
    const transport = new StdioClientTransport({ command: mode === 'lazy' ? lazy : process.execPath,
      args: mode === 'lazy' ? ['--cache-dir', join(project, 'lazy-cache'), '--cache-ttl-ms', '0', '--idle-ms', idle, '--', process.execPath, ...args] : args,
      cwd: project, env: { ...env, CG_PROXY_IDLE_MS: idle, CG_PROXY_DISCOVERY_IDLE_MS: idle }, stderr: 'pipe' });
    let logs = ''; transport.stderr.on('data', data => { logs += data; });
    const client = new Client({ name: 'reliability-smoke', version: '1' });
    const peer = { client, logs: () => logs, label }; peers.push(peer);
    await client.connect(transport, { timeout: 180000 });
    const tools = await client.listTools({}, { timeout: 180000 });
    assert.ok(tools.tools.some(tool => tool.name === 'codegraph_explore'));
    rememberProcesses();
    return client;
  }
  const call = (client, name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
  async function explore(client, query = 'greet') {
    const result = await call(client, 'codegraph_explore', { projectPath: project, query, maxFiles: 2 });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.ok(JSON.stringify(result).includes(query), JSON.stringify(result));
    rememberProcesses();
    return result;
  }
  let busySyncChecked = false;
  async function syncWithBusyCheck(client, indexPath) {
    let result = await call(client, 'codegraph_sync', { indexPath });
    if (result.isError) {
      const output = JSON.parse(result.content[0].text);
      assert.match(output.stderr, /lock|rebuild.*progress|index.*available/i, JSON.stringify(output));
      const status = await call(client, 'codegraph_status', { projectPath: project });
      assert.ok(!status.isError); assert.equal(JSON.parse(status.content[0].text).initialized, true);
      await sleep(2000);
      // This is an explicit test-client retry after checking status. The server
      // must return the busy result without silently replaying any operation.
      result = await call(client, 'codegraph_sync', { indexPath });
      busySyncChecked = true;
    }
    assert.ok(!result.isError, JSON.stringify(result));
    assert.equal(JSON.parse(result.content[0].text).exitCode, 0);
  }
  try {
    if (shutdown === 'close') {
      const cold = await Promise.all([open('cold-1'), open('cold-2')]);
      await Promise.all(cold.map(client => client.close()));
      const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
      for (let attempt = 0; attempt < 50 && [...ownedPids].some(alive); attempt++) await sleep(100);
      assert.deepEqual([...ownedPids].filter(alive), [], 'Cold discovery processes should stop');
    }
    const a = await open('owner'); await explore(a);
    const ownerPeer = peers.find(peer => peer.label === 'owner');
    const ownerLogOffset = ownerPeer.logs().length;
    const b = await open('peer'); await explore(b);
    const active = Array.from({ length: 8 }, () => call(b, 'codegraph_explore', { projectPath: project, query: 'greet', maxFiles: 1 }));
    if (shutdown === 'close') await a.close();
    else {
      const expired = () => /idle-expired|mcp-lazy: backend stopped/.test(ownerPeer.logs().slice(ownerLogOffset));
      for (let attempt = 0; attempt < 250 && !expired(); attempt++) await sleep(100);
      assert.ok(expired(), 'Owner must actually expire before testing peer recovery');
    }
    for (const result of await Promise.all(active)) {
      if (result.isError) assert.equal(result.content[0].text, connectionClosedMessage);
      else assert.ok(JSON.stringify(result).includes('greet'));
    }
    await explore(b);
    const modeBeforeRebuild = JSON.parse(readFileSync(join(project, '.codegraph', 'writer.pid'), 'utf8')).mode;
    const initialStatus = await call(b, 'codegraph_status', { projectPath: project });
    assert.ok(!initialStatus.isError);
    const { indexPath } = JSON.parse(initialStatus.content[0].text);
    const fallbackRebuild = await call(b, 'codegraph_index', { indexPath });
    assert.ok(!fallbackRebuild.isError, JSON.stringify(fallbackRebuild));
    await explore(b);
    const c = await open('discovery'); await c.close(); await explore(b);
    const reader = await open('reader'); await explore(reader);
    const status = await call(b, 'codegraph_status', { projectPath: project });
    assert.ok(!status.isError, JSON.stringify(status));
    assert.equal(JSON.parse(status.content[0].text).indexPath, indexPath);
    for (const name of ['codegraph_index']) {
      const result = await call(b, name, { indexPath });
      assert.ok(!result.isError, `${name}: ${JSON.stringify(result)}`);
      assert.equal(JSON.parse(result.content[0].text).exitCode, 0);
    }
    await syncWithBusyCheck(b, indexPath);
    writeFileSync(join(project, 'added.js'), 'export function afterPeerRebuildMarker() { return "fresh"; }\n');
    await syncWithBusyCheck(b, indexPath);
    await explore(reader, 'afterPeerRebuildMarker');
    await explore(b, 'afterPeerRebuildMarker');
    console.log(JSON.stringify({ mode, shutdown, upstream: upstream.version, modeBeforeRebuild, concurrentClients: 'passed', ownerLossRecovery: 'passed', rebuildAfterOwnerLoss: 'passed', discoveryCleanup: 'passed', rebuildWithPeer: 'passed', syncVisibleToPeer: 'passed', busySyncChecked }));
  } catch (error) {
    for (const peer of peers) console.error(`${mode}/${peer.label}: ${peer.logs()}`);
    throw error;
  } finally {
    rememberProcesses();
    await Promise.all(peers.map(peer => peer.client.close()));
  }
  // Only inspect PIDs recorded in this unique synthetic index. Never terminate
  // processes discovered elsewhere or infer ownership from a process name.
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let attempt = 0; attempt < 50 && [...ownedPids].some(alive); attempt++) await sleep(100);
  assert.deepEqual([...ownedPids].filter(alive), [], `Synthetic ${mode} processes were not cleaned up`);
  assert.ok(existsSync(join(project, '.codegraph')));
}
