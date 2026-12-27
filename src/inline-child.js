import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { startChild } from './child.js';

/** Keep the restartable worker in-process; older published workers retain stdio compatibility. */
export async function startWorker(args, options = {}) {
  const module = await import(pathToFileURL(args[0]).href);
  if (typeof module.createWorker !== 'function') return startChild(args, options);
  const input = new PassThrough();
  const output = new PassThrough();
  let closed = false;
  const worker = module.createWorker({ ...options, exit: () => {
    closed = true;
    input.destroy(); output.end();
    options.onclose?.();
  } });
  createInterface({ input: output, crlfDelay: Infinity }).on('line', line => options.onmessage?.(JSON.parse(line)));
  worker.connect(input, output);
  return {
    send(message) {
      if (closed || worker.closed) throw new Error('Backend disconnected before accepting the message');
      input.write(JSON.stringify(message) + '\n');
    },
    close: () => worker.close(),
  };
}
