import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Proxy } from '../src/proxy.js';
import { startWorker } from '../src/inline-child.js';
const options = JSON.parse(process.argv[2]);
process.env.CG_PROXY_IDLE_MS = String(options.retention ?? 60000);
process.env.CG_PROXY_DISCOVERY_IDLE_MS = process.env.CG_PROXY_IDLE_MS;
process.env.CG_TEST_PID_FILE = join(options.cwd, 'pids.json');
const proxy = new Proxy({ role: 'adapter', cwd: options.cwd,
  target: async () => {
    appendFileSync(options.starts, 'start\n');
    return { args: [fileURLToPath(new URL('../src/cli.js', import.meta.url)), '--worker'], version: 'fixture' };
  },
  spawn: (args, settings) => startWorker(args, { ...settings, target: async () => ({ args: [fileURLToPath(new URL('./inline-fixture.js', import.meta.url))], version: 'fixture' }) }),
  exit: () => process.exit(0),
});
proxy.connect(process.stdin, process.stdout);
