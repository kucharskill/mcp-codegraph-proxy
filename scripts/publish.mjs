import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repository = 'kucharskill/mcp-codegraph-proxy';
const baseline = 'd93b90e149babc267dd559334e432197dcb00089';
function git(cwd, args, options = {}) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr || result.error}`);
  return result.stdout.trim();
}
export function increment(version, bump = 'patch') {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !['patch', 'minor', 'major'].includes(bump)) throw new Error('Invalid version increment');
  const parts = version.split('.').map(Number), index = ['major', 'minor', 'patch'].indexOf(bump);
  parts[index]++;
  for (let i = index + 1; i < parts.length; i++) parts[i] = 0;
  return parts.join('.');
}
function compare(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}
function bumpFor(message) {
  const instructions = message.split(/\r?\n/).filter(line => /^Release-Bump:/i.test(line));
  if (!instructions.length) return 'patch';
  if (instructions.length !== 1 || !/^Release-Bump: (patch|minor|major)$/i.test(instructions[0])) throw new Error('Invalid Release-Bump instruction');
  return instructions[0].split(': ')[1].toLowerCase();
}
function versionCommit(cwd, source, version) {
  mkdirSync(join(cwd, '.tmp'), { recursive: true });
  const index = join(cwd, '.tmp', `release-index-${process.pid}`);
  const date = git(cwd, ['show', '-s', '--format=%cI', source]);
  const env = { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'github-actions[bot]', GIT_COMMITTER_NAME: 'github-actions[bot]', GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com', GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  try {
    git(cwd, ['read-tree', source], { env });
    for (const path of ['package.json', 'package-lock.json']) {
      const data = JSON.parse(git(cwd, ['show', `${source}:${path}`]));
      data.version = version;
      if (path === 'package-lock.json') data.packages[''].version = version;
      const blob = git(cwd, ['hash-object', '-w', '--stdin'], { input: JSON.stringify(data, null, 2) + '\n' });
      git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { env });
    }
    const tree = git(cwd, ['write-tree'], { env });
    return git(cwd, ['commit-tree', tree, '-p', source], { env, input: `Release v${version} [skip ci]\n\nRelease-Source: ${source}\n` });
  } finally { rmSync(index, { force: true }); }
}
function validateReservation(cwd, entry) {
  const commit = git(cwd, ['rev-parse', `${entry.tag}^{commit}`]);
  if (commit !== entry.commit || git(cwd, ['show', '-s', '--format=%P', commit]) !== entry.source) throw new Error(`Release source mismatch: ${entry.tag}`);
  for (const path of ['package.json', 'package-lock.json']) {
    const data = JSON.parse(git(cwd, ['show', `${commit}:${path}`]));
    if (data.version !== entry.version || (path === 'package-lock.json' && data.packages[''].version !== entry.version)) throw new Error(`Release version mismatch: ${entry.tag}`);
  }
  const changed = git(cwd, ['diff-tree', '--no-commit-id', '--name-only', '-r', commit]).split('\n');
  if (changed.some(path => !['package.json', 'package-lock.json'].includes(path))) throw new Error(`Unexpected release bookkeeping: ${entry.tag}`);
}

// Tags reserve versions before checks/publication; retries reuse that reservation.
// Version commits live on tags instead of main to prevent recursive release events.
export async function planReleases(cwd, api, { target = 'HEAD', start = baseline, registry = fetch } = {}) {
  git(cwd, ['merge-base', '--is-ancestor', start, target]);
  const sources = git(cwd, ['rev-list', '--reverse', '--topo-order', `${start}..${target}`]).split('\n').filter(Boolean);
  const tags = git(cwd, ['tag', '--list', 'v*']).split('\n').filter(tag => /^v\d+\.\d+\.\d+$/.test(tag));
  let version = tags.map(tag => tag.slice(1)).sort(compare).at(-1);
  if (!version) throw new Error('Missing baseline version tag');
  const reservations = new Map();
  for (const tag of tags) {
    let entry;
    try { entry = JSON.parse(git(cwd, ['for-each-ref', '--format=%(contents)', `refs/tags/${tag}`])); } catch { continue; }
    if (entry?.kind !== 'codegraph-npm-release') continue;
    if (entry.tag !== tag || entry.version !== tag.slice(1) || reservations.has(entry.source)) throw new Error(`Invalid release reservation: ${tag}`);
    validateReservation(cwd, entry);
    reservations.set(entry.source, entry);
  }
  const pending = [];
  const exceptionFile = join(cwd, '.github', 'release-exceptions.json');
  const exceptions = existsSync(exceptionFile) ? JSON.parse(readFileSync(exceptionFile, 'utf8')) : {};
  for (const source of sources) {
    let entry = reservations.get(source);
    if (!entry) {
      version = increment(version, bumpFor(git(cwd, ['show', '-s', '--format=%B', source])));
      const commit = versionCommit(cwd, source, version), tag = `v${version}`;
      entry = { kind: 'codegraph-npm-release', source, version, tag, commit };
      git(cwd, ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'tag', '-a', tag, commit, '-m', JSON.stringify(entry)]);
    }
    // Also retries a reservation whose previous tag push failed.
    git(cwd, ['push', 'origin', `refs/tags/${entry.tag}`]);
    const release = await api(`/releases/tags/${entry.tag}`);
    const exception = exceptions[source];
    if (exception) {
      if (exception.version !== entry.version || typeof exception.reason !== 'string' || !exception.reason.trim() || (release && !release.draft)) throw new Error(`Invalid unpublished release exception: ${entry.tag}`);
      const published = await registry(`https://registry.npmjs.org/mcp-codegraph-proxy/${entry.version}?verify=${Date.now()}`);
      if (published.status !== 404) throw new Error(`Cannot quarantine a published or unverified version: ${entry.tag}`);
      console.log(`Unpublished release ${entry.tag} quarantined: ${exception.reason}`);
      continue;
    }
    if (!release || release.draft) pending.push(entry);
  }
  return pending;
}

export function checkedArchive(directory, entry) {
  const archive = JSON.parse(readFileSync(join(directory, 'archive.json'), 'utf8'));
  if (archive.name !== 'mcp-codegraph-proxy' || archive.version !== entry.version || archive.filename !== `mcp-codegraph-proxy-${entry.version}.tgz`) throw new Error('Unexpected release archive');
  if (!archive.files?.length || archive.files.some(file => !/^(src\/[a-z-]+\.js|package\.json|README\.md|LICENSE)$/.test(file.path))) throw new Error('Unexpected archive paths');
  const filename = join(directory, archive.filename);
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(filename)).digest('base64');
  if (integrity !== archive.integrity) throw new Error('Checked archive integrity mismatch');
  return { archive, filename };
}

export async function publishReleases(cwd, entries, api, { registry = fetch, publish = filename => {
  const result = spawnSync('npm', ['publish', filename, '--ignore-scripts', '--access', 'public', '--tag', 'latest', '--provenance'], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('npm publish failed');
} } = {}) {
  for (const entry of entries) {
    validateReservation(cwd, entry);
    const root = join(cwd, '.tmp', 'artifacts');
    const named = join(root, entry.tag);
    // download-artifact can flatten a single artifact even with merge disabled.
    const directory = entries.length === 1 && !existsSync(join(named, 'archive.json')) ? root : named;
    const { archive, filename } = checkedArchive(directory, entry);
    const url = `https://registry.npmjs.org/mcp-codegraph-proxy/${entry.version}?verify=${Date.now()}`;
    let response = await registry(url);
    if (response.ok) {
      const integrity = (await response.json()).dist?.integrity;
      if (integrity && integrity !== archive.integrity) throw new Error('Published version has different integrity');
    } else {
      if (response.status !== 404) throw new Error(`Registry check failed: ${response.status}`);
      await publish(filename);
    }
    let available = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      response = await registry(`${url}&attempt=${attempt}`);
      if (response.ok) {
        const manifest = await response.json();
        if (manifest.dist?.integrity && manifest.dist.integrity !== archive.integrity) throw new Error('Published version has different integrity');
        if (manifest.dist?.integrity === archive.integrity) { available = true; break; }
      } else if (response.status !== 404) throw new Error(`Registry verification failed: ${response.status}`);
      await new Promise(done => setTimeout(done, 10000));
    }
    if (!available) throw new Error(`Registry availability pending for ${entry.tag}; rerun this release`);
    const existing = await api(`/releases/tags/${entry.tag}`);
    if (existing?.draft) throw new Error(`Unexpected draft release: ${entry.tag}`);
    if (!existing) await api('/releases', { method: 'POST', body: JSON.stringify({ tag_name: entry.tag, name: entry.tag, body: `Source commit: ${entry.source}\n\nnpm: https://www.npmjs.com/package/mcp-codegraph-proxy/v/${entry.version}`, generate_release_notes: true }) });
    console.log(`Released ${entry.tag} from ${entry.source}`);
  }
}

async function github(path, options = {}) {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, { ...options, headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${process.env.GH_TOKEN}`, 'X-GitHub-Api-Version': '2022-11-28', ...options.headers } });
  if (response.status === 404 && !options.method) return null;
  if (!response.ok) throw new Error(`GitHub request failed: ${response.status}`);
  return response.json();
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.GITHUB_REPOSITORY !== repository || process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('Unexpected publishing repository or branch');
  if (process.argv[2] === 'plan') {
    const entries = await planReleases(process.cwd(), github);
    appendFileSync(process.env.GITHUB_OUTPUT, `releases=${JSON.stringify(entries)}\nhas_releases=${entries.length > 0}\n`);
    console.log(JSON.stringify(entries));
  } else if (process.argv[2] === 'publish') {
    await publishReleases(process.cwd(), JSON.parse(process.env.RELEASES), github);
  } else throw new Error('Use plan or publish');
}
