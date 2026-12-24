// Migraciones D1 locales y luego wrangler dev (API + assets, :8787), un Resend, una IA y un GitHub de mentira (:8788, los emails salen en la consola) y astro dev (:4321, proxy /api → :8787).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { MAIL_PORT, startMailServer } from './dev-mail.ts';

const config = ['--config', 'apps/api/wrangler.jsonc'];
if (!existsSync('apps/api/.dev.vars')) {
  console.error('Falta apps/api/.dev.vars: cp apps/api/.dev.vars.example apps/api/.dev.vars y pon COLEGAS_SECRET (openssl rand -hex 32).');
  process.exit(1);
}
// wrangler exige que exista el directorio de assets; en desarrollo las páginas las sirve astro dev.
mkdirSync('apps/web/dist', { recursive: true });
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'colegas-app-eu', '--local', ...config], { stdio: 'inherit' });

startMailServer();
const mail = ['--var', 'RESEND_API_KEY:dev', '--var', `RESEND_API_URL:http://127.0.0.1:${MAIL_PORT}`, '--var', `AI_URL:http://127.0.0.1:${MAIL_PORT}/ai`,
  '--var', `GITHUB_RELEASES_URL:http://127.0.0.1:${MAIL_PORT}/releases`];
// --local: el binding AI siempre es remoto y pediría iniciar sesión en Cloudflare.
const procs = [
  spawn('npx', ['wrangler', 'dev', '--local', '--port', '8787', '--infer-origin-from-routes=false', ...mail, ...config], { stdio: 'inherit' }),
  spawn('npm', ['run', 'dev', '-w', '@colegas/web'], { stdio: 'inherit' }),
];

const stop = () => {
  procs.forEach((p) => p.kill('SIGTERM'));
  process.exitCode ??= 0;
  setTimeout(() => process.exit(), 500);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
procs.forEach((p) => p.on('exit', stop));
