import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { upstreamLaunch } from '../src/upstream-launch.js';
function fixture() {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync(resolve('.tmp/native-launch-'));
  const pkg = join(root, 'node_modules/@colbymchenry/codegraph');
  const bundle = join(root, 'node_modules/@colbymchenry/codegraph-win32-x64');
  mkdirSync(pkg, { recursive: true }); mkdirSync(join(bundle, 'lib/dist/bin'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@colbymchenry/codegraph', version: '1.0.0', optionalDependencies: { '@colbymchenry/codegraph-win32-x64': '1.0.0' } }));
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  const entry = join(bundle, 'lib/dist/bin/codegraph.js'); writeFileSync(entry, '');
  const command = join(bundle, 'node.exe'); writeFileSync(command, '');
  const shim = join(pkg, 'npm-shim.js');
  writeFileSync(shim, `function resolveInstalledBundle() { var nodeExe = require.resolve(pkg + '/node.exe'); var entry = require.resolve(pkg + '/lib/dist/bin/codegraph.js'); return { command: nodeExe, args: liftoff(entry) }; }\nfunction liftoff(entry) { return ['--liftoff-only', '--disable-warning=ExperimentalWarning', '--max-semi-space-size=16', entry].concat(process.argv.slice(2)); }`);
  return { shim, command, entry, bundle, options: { platform: 'win32', arch: 'x64', shimHashes: new Set([createHash('sha256').update(readFileSync(shim)).digest('hex')]) } };
}
test('Windows native launch preserves the shim runtime flags and CLI arguments', () => {
  const f = fixture();
  assert.deepEqual(upstreamLaunch([f.shim, 'serve', '--mcp'], f.options), {
    command: f.command, args: ['--liftoff-only', '--disable-warning=ExperimentalWarning', '--max-semi-space-size=16', f.entry, 'serve', '--mcp'], codegraphHost: true,
  });
  const args = [f.shim, 'init', '--yes', 'C:/project with spaces'];
  assert.deepEqual(upstreamLaunch(args, { platform: 'linux' }), { command: process.execPath, args });
});
test('missing bundles, version mismatch and changed launcher contract preserve upstream fallback', () => {
  const f = fixture(), args = [f.shim, 'serve', '--mcp'];
  const fallback = () => assert.deepEqual(upstreamLaunch(args, f.options), { command: process.execPath, args });
  assert.deepEqual(upstreamLaunch(args, { platform: 'win32', arch: 'x64' }), { command: process.execPath, args }, 'Unrecognized shim must retain its original behavior');
  writeFileSync(join(f.bundle, 'package.json'), JSON.stringify({ version: '2.0.0' })); fallback();
  writeFileSync(join(f.bundle, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  const native = upstreamLaunch(args, f.options); assert.equal(native.command, f.command);
  unlinkSync(f.command); fallback(); writeFileSync(f.command, '');
  writeFileSync(f.shim, 'different upstream launcher'); fallback();
});
