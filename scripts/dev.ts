// Arranca API (con --watch) y Astro dev en paralelo; Ctrl+C para ambos.
import { spawn } from 'node:child_process';

const procs = [
  spawn(process.execPath, ['--watch', 'apps/api/src/main.ts'], { stdio: 'inherit' }),
  spawn('npm', ['run', 'dev', '-w', '@cartinos/web'], { stdio: 'inherit' }),
];

const stop = () => procs.forEach((p) => p.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
procs.forEach((p) => p.on('exit', stop));
