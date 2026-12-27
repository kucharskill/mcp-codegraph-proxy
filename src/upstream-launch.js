import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

/** Bypass only the recognized installed Windows launcher; its download fallback stays authoritative. */
export function upstreamLaunch(args, { platform = process.platform, arch = process.arch, shimHashes = new Set(['e888db479d999529005bfeea18b9a631f720b528624c6fa7ae735001f956392d']) } = {}) {
  const fallback = { command: process.execPath, args };
  if (platform !== 'win32' || basename(args[0] ?? '') !== 'npm-shim.js') return fallback;
  try {
    const root = dirname(args[0]);
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (pkg.name !== '@colbymchenry/codegraph') return fallback;
    const shim = readFileSync(args[0], 'utf8');
    // Unknown launcher revisions keep their own setup, runtime selection and download behavior.
    if (!shimHashes.has(createHash('sha256').update(shim).digest('hex'))) return fallback;
    if (!shim.includes("require.resolve(pkg + '/node.exe')") ||
        !shim.includes("require.resolve(pkg + '/lib/dist/bin/codegraph.js')") ||
        !shim.includes('return { command: nodeExe, args: liftoff(entry) };')) return fallback;
    const literals = shim.match(/function liftoff\(entry\)\s*\{\s*return \[([^\]]+)\s*\,\s*entry\]\.concat\(process\.argv\.slice\(2\)\);\s*\}/)?.[1];
    if (!literals) return fallback;
    const tokens = literals.split(',').map(s => s.trim());
    if (!tokens.every(s => /^(['"])--[a-zA-Z0-9_=-]+\1$/.test(s))) return fallback;
    const flags = tokens.map(s => s.slice(1, -1));
    const require = createRequire(args[0]);
    const bundleName = `@colbymchenry/codegraph-${platform}-${arch}`;
    const bundle = JSON.parse(readFileSync(require.resolve(`${bundleName}/package.json`), 'utf8'));
    if (bundle.version !== pkg.version || pkg.optionalDependencies?.[bundleName] !== bundle.version) return fallback;
    const command = require.resolve(`${bundleName}/node.exe`);
    const entry = require.resolve(`${bundleName}/lib/dist/bin/codegraph.js`);
    if (!existsSync(command) || !existsSync(entry)) return fallback;
    return { command, args: [...flags, entry, ...args.slice(1)], codegraphHost: true };
  } catch { return fallback; }
}
