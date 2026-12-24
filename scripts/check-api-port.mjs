import { createServer } from 'node:net';

// Detect a busy API port before the compiler watcher starts and masks a failed bind.
const port = Number(process.env.API_PORT ?? 3001);
const probe = createServer();
probe.once('error', (error) => {
  console.error(`API 127.0.0.1:${port}: ${error.message}`);
  process.exitCode = 1;
});
probe.listen(port, '127.0.0.1', () => probe.close());
