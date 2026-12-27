import { writeFileSync } from 'node:fs';
writeFileSync(process.env.CG_TEST_PID_FILE, JSON.stringify([process.pid, process.ppid]));
await import('./fixture.js');
