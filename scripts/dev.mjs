import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workspace = (path) => fileURLToPath(new URL(path, import.meta.url));
const children = [];
let stopping = false;

function stop(exitCode) {
  if (stopping) {
    return;
  }

  stopping = true;
  process.exitCode = exitCode;

  for (const { pid } of children) {
    if (pid === undefined) {
      continue;
    }

    try {
      // Each command owns a process group, including any workers it started.
      process.kill(-pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') {
        throw error;
      }
    }
  }
}

function start(path) {
  const child = spawn('npm', ['run', 'dev'], {
    cwd: workspace(path),
    detached: true,
    stdio: 'inherit',
  });

  children.push(child);
  child.once('error', (error) => {
    console.error(error.message);
    stop(1);
  });
  child.once('exit', (code) => stop(code || 1));
}

process.once('SIGINT', () => stop(130));
process.once('SIGTERM', () => stop(143));

start('../apps/api/');
start('../apps/web/');
