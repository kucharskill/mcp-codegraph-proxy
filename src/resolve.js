import spawn from 'cross-spawn';
import { fileURLToPath } from 'node:url';
import { createJob } from './job.js';
import { milliseconds } from './meta.js';
export async function resolveLatest(name, { signal } = {}) {
  signal?.throwIfAborted();
  const job = await createJob();
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_(package|call)$/i.test(key)));
    const launch = { command: 'npx', protect: true, args: ['-y', '--prefer-online', `--package=${name}@latest`, '--', 'node', fileURLToPath(new URL('./resolve-entry.js', import.meta.url)), name] };
    const child = spawn(process.execPath, [fileURLToPath(new URL('./host.js', import.meta.url))], { env: { ...env, CG_PROXY_HOST: JSON.stringify(launch) }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    let output = '';
    let settled = false;
    let failure;
    let killTimer;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', abort);
      job.close();
      error ? reject(error) : resolve(value);
    };
    const stop = error => {
      failure ??= error;
      child.stdin.end();
      if (process.platform === 'win32') { job.close(); child.kill('SIGKILL'); }
      else killTimer ??= setTimeout(() => child.kill('SIGKILL'), 5000);
    };
    const abort = () => stop(new Error('Package resolution cancelled because the MCP connection closed'));
    const timer = setTimeout(() => stop(new Error(`Timed out resolving ${name}`)), milliseconds('CG_PROXY_STARTUP_MS', 180000));
    child.stdin.on('error', error => finish(error));
    child.once('spawn', () => { try { if (signal?.aborted) return abort(); job.assign(child.pid); child.stdin.write(JSON.stringify({ method: 'proxy/gate' }) + '\n'); } catch (error) { stop(error); } });
    child.once('error', error => finish(error));
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 65536) stop(new Error('Resolver output too large')); });
    child.once('close', code => {
      if (failure) return finish(failure);
      if (code !== 0) return finish(new Error(`npm could not resolve ${name} (exit ${code})`));
      try { const value = JSON.parse(output); if (!value.entry || !value.version) throw new Error('Invalid resolver output'); finish(null, value); }
      catch (error) { finish(error); }
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
