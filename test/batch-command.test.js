import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join, normalize } from 'node:path';
import spawn from 'cross-spawn';

test('Windows batch commands found on PATH retain their installation directory', { skip: process.platform !== 'win32' }, () => {
  mkdirSync('.tmp', { recursive: true });
  const cwd = mkdtempSync(resolve('.tmp/batch-command-'));
  const bin = join(cwd, 'bin with spaces'); mkdirSync(bin);
  writeFileSync(join(bin, 'codegraph-test-command.cmd'), '@echo off\r\n@echo %~dp0\r\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'));
  env.PATH = bin + ';' + process.env.PATH;
  const result = spawn.sync('codegraph-test-command.cmd', [], { cwd, env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(normalize(result.stdout.trim()), normalize(bin + '/'));
});
