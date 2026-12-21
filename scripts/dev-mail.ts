// Resend de mentira para desarrollo: escribe los emails en la consola y devuelve el último en GET /?to=<email>.
import { createServer } from 'node:http';

export const MAIL_PORT = 8788;
type Mail = { to: string[]; subject: string; text: string };

export function startMailServer(): void {
  const last = new Map<string, Mail>();
  createServer((req, res) => {
    if (req.method === 'GET') {
      const mail = last.get(new URL(req.url!, 'http://x').searchParams.get('to') ?? '');
      return void res.writeHead(mail ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(mail ?? null));
    }
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      const mail = JSON.parse(body) as Mail;
      last.set(mail.to[0]!, mail);
      console.log(`\n--- Email para ${mail.to.join(', ')} ---\n${mail.text}---\n`);
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"dev"}');
    });
  }).listen(MAIL_PORT, '127.0.0.1');
}
