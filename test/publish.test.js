import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { increment, planReleases, checkedArchive, publishReleases } from '../scripts/publish.mjs';

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function fixture() {
  mkdirSync('.tmp', { recursive: true });
  const cwd = mkdtempSync(resolve('.tmp/release-test-'));
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Release fixture');
  git(cwd, 'config', 'user.email', 'fixture@example.invalid');
  git(cwd, 'config', 'core.hooksPath', '.disabled-hooks');
  git(cwd, 'config', 'commit.gpgsign', 'false');
  git(cwd, 'config', 'tag.gpgsign', 'false');
  const remote = join(cwd, '.tmp', 'remote.git');
  mkdirSync(remote, { recursive: true });
  git(remote, 'init', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'mcp-codegraph-proxy', version: '0.4.4' }));
  writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify({ name: 'mcp-codegraph-proxy', version: '0.4.4', lockfileVersion: 3, packages: { '': { version: '0.4.4' } } }));
  git(cwd, 'add', 'package.json', 'package-lock.json');
  git(cwd, 'commit', '-m', 'Baseline');
  const start = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'tag', 'v0.4.4');
  const commit = (path, message) => {
    writeFileSync(join(cwd, path), message);
    git(cwd, 'add', path); git(cwd, 'commit', '-m', message);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const releases = new Map();
  const api = async (path, options) => {
    if (options?.method === 'POST') {
      const value = JSON.parse(options.body); releases.set(`/releases/tags/${value.tag_name}`, value); return value;
    }
    return releases.get(path) ?? null;
  };
  return { cwd, start, commit, api, releases };
}
function archive(cwd, entry) {
  const dir = join(cwd, '.tmp', 'artifacts', entry.tag);
  mkdirSync(dir, { recursive: true });
  const bytes = Buffer.from(`synthetic archive ${entry.source}`);
  const metadata = { name: 'mcp-codegraph-proxy', version: entry.version, filename: `mcp-codegraph-proxy-${entry.version}.tgz`, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'), files: [{ path: 'package.json' }] };
  writeFileSync(join(dir, metadata.filename), bytes);
  writeFileSync(join(dir, 'archive.json'), JSON.stringify(metadata));
  return { dir, metadata };
}

test('release queue includes each documentation/runtime commit and retries assigned versions', async () => {
  const f = fixture();
  const first = f.commit('README.md', 'Improve usage documentation');
  const second = f.commit('runtime.js', 'Improve execution');
  const queue = await planReleases(f.cwd, f.api, { start: f.start });
  assert.deepEqual(queue.map(x => [x.source, x.version]), [[first, '0.4.5'], [second, '0.4.6']]);
  assert.deepEqual(await planReleases(f.cwd, f.api, { start: f.start }), queue);
  assert.equal(git(f.cwd, 'rev-parse', 'HEAD'), second);
  assert.equal(JSON.parse(readFileSync(join(f.cwd, 'package.json'))).version, '0.4.4');
  for (const entry of queue) {
    assert.equal(git(f.cwd, 'show', '-s', '--format=%P', entry.commit), entry.source);
    assert.match(git(f.cwd, 'show', '-s', '--format=%B', entry.commit), /\[skip ci\]/);
    assert.equal(JSON.parse(git(f.cwd, 'show', `${entry.commit}:package.json`)).version, entry.version);
    assert.equal(JSON.parse(git(f.cwd, 'show', `${entry.commit}:package-lock.json`)).packages[''].version, entry.version);
    assert.equal(git(f.cwd, 'ls-remote', 'origin', `refs/tags/${entry.tag}`).split(/\s/)[0], git(f.cwd, 'rev-parse', entry.tag));
  }
  f.releases.set(`/releases/tags/${queue[0].tag}`, { tag_name: queue[0].tag });
  assert.deepEqual(await planReleases(f.cwd, f.api, { start: f.start }), [queue[1]]);
  f.releases.set(`/releases/tags/${queue[1].tag}`, { tag_name: queue[1].tag });
  assert.deepEqual(await planReleases(f.cwd, f.api, { start: f.start }), []);
});

test('explicit increments are recorded in source commits and invalid instructions block releases', async () => {
  assert.equal(increment('1.9.9'), '1.9.10');
  assert.equal(increment('1.9.9', 'minor'), '1.10.0');
  assert.equal(increment('1.9.9', 'major'), '2.0.0');
  const f = fixture();
  f.commit('README.md', 'New capability\n\nRelease-Bump: minor');
  const queue = await planReleases(f.cwd, f.api, { start: f.start });
  assert.equal(queue[0].version, '0.5.0');
  f.commit('other.md', 'Invalid instruction\n\nRelease-Bump: typo');
  await assert.rejects(planReleases(f.cwd, f.api, { start: f.start }), /Invalid Release-Bump/);
});

test('checked archives reject tampering and private paths', async () => {
  const f = fixture(); f.commit('README.md', 'Usage');
  const [entry] = await planReleases(f.cwd, f.api, { start: f.start });
  const { dir, metadata } = archive(f.cwd, entry);
  checkedArchive(dir, entry);
  writeFileSync(join(dir, metadata.filename), 'altered');
  assert.throws(() => checkedArchive(dir, entry), /integrity/);
  metadata.files.push({ path: 'AGENTS.md' });
  writeFileSync(join(dir, 'archive.json'), JSON.stringify(metadata));
  assert.throws(() => checkedArchive(dir, entry), /archive paths/);
});

test('publication resumes a matching npm upload after GitHub failure and rejects mismatched bytes', async () => {
  const f = fixture(); f.commit('README.md', 'Usage');
  const entries = await planReleases(f.cwd, f.api, { start: f.start });
  const { metadata } = archive(f.cwd, entries[0]);
  let uploaded = false, uploads = 0;
  const registry = async () => uploaded ? { ok: true, json: async () => ({ dist: { integrity: metadata.integrity } }) } : { ok: false, status: 404 };
  const options = { registry, publish: async () => { uploads++; uploaded = true; } };
  await assert.rejects(publishReleases(f.cwd, entries, async (path, opts) => {
    if (opts?.method === 'POST') throw new Error('synthetic GitHub failure');
    return f.api(path, opts);
  }, options), /synthetic GitHub failure/);
  assert.deepEqual(await planReleases(f.cwd, f.api, { start: f.start }), entries);
  await publishReleases(f.cwd, entries, f.api, options);
  await publishReleases(f.cwd, entries, f.api, options);
  assert.equal(uploads, 1); assert.equal(f.releases.size, 1);
  assert.deepEqual(await planReleases(f.cwd, f.api, { start: f.start }), []);
  await assert.rejects(publishReleases(f.cwd, entries, f.api, { registry: async () => ({ ok: true, json: async () => ({ dist: { integrity: 'different' } }) }), publish: () => assert.fail('must not overwrite a version') }), /different integrity/);
});

test('failed publication leaves the same source/version pending and blocks later versions', async () => {
  const f = fixture(); f.commit('README.md', 'First'); f.commit('runtime.js', 'Second');
  const entries = await planReleases(f.cwd, f.api, { start: f.start });
  for (const entry of entries) archive(f.cwd, entry);
  let attempts = 0;
  await assert.rejects(publishReleases(f.cwd, entries, f.api, { registry: async () => ({ ok: false, status: 404 }), publish: () => { attempts++; throw new Error('synthetic failure'); } }), /synthetic failure/);
  assert.equal(attempts, 1); assert.equal(f.releases.size, 0);
  assert.deepEqual(await planReleases(f.cwd, f.api, { start: f.start }), entries);
});

test('an explicit exception quarantines an unpublished version without moving its tag or skipping later commits', async () => {
  const f = fixture(); const failed = f.commit('runtime.js', 'Broken platform dependency');
  f.commit('README.md', 'Correct dependency');
  const entries = await planReleases(f.cwd, f.api, { start: f.start });
  const originalTag = git(f.cwd, 'rev-parse', entries[0].tag);
  mkdirSync(join(f.cwd, '.github'));
  writeFileSync(join(f.cwd, '.github', 'release-exceptions.json'), JSON.stringify({ [failed]: { version: entries[0].version, reason: 'Unpublished platform regression' } }));
  const options = { start: f.start, registry: async () => ({ status: 404 }) };
  assert.deepEqual(await planReleases(f.cwd, f.api, options), [entries[1]]);
  assert.equal(git(f.cwd, 'rev-parse', entries[0].tag), originalTag);
  await assert.rejects(planReleases(f.cwd, f.api, { ...options, registry: async () => ({ status: 200 }) }), /Cannot quarantine/);
  f.releases.set(`/releases/tags/${entries[0].tag}`, { tag_name: entries[0].tag });
  await assert.rejects(planReleases(f.cwd, f.api, options), /Invalid unpublished release exception/);
});

test('a single downloaded artifact may be flat without changing the checked package', async () => {
  const f = fixture(); f.commit('README.md', 'Usage');
  const entries = await planReleases(f.cwd, f.api, { start: f.start });
  const { dir, metadata } = archive(f.cwd, entries[0]);
  const root = join(f.cwd, '.tmp', 'artifacts');
  for (const name of ['archive.json', metadata.filename]) renameSync(join(dir, name), join(root, name));
  let uploaded = false;
  await publishReleases(f.cwd, entries, f.api, { registry: async () => uploaded ? { ok: true, json: async () => ({ dist: { integrity: metadata.integrity } }) } : { ok: false, status: 404 }, publish: async file => { assert.equal(file, join(root, metadata.filename)); uploaded = true; } });
  assert.equal(uploaded, true); assert.equal(f.releases.size, 1);
});
