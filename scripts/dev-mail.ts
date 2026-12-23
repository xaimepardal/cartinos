// Resend de mentira para desarrollo: escribe los emails en la consola y devuelve el último en GET /?to=<email>. En POST /ai, Workers AI:
// siempre lee el mismo ticket.
import { createServer } from 'node:http';

export const MAIL_PORT = 8788;
const RECEIPT = {
  title: 'Taberna do Porto', date: new Date().toISOString().slice(0, 10), total: 47,
  items: [
    { name: 'Polbo á feira', quantity: 1, price: 16.5 }, { name: 'Pementos de Padrón', quantity: 1, price: 8 },
    { name: 'Croquetas', quantity: 1, price: 9 }, { name: 'Cervexa', quantity: 3, price: 7.5 }, { name: 'Tarta de Santiago', quantity: 1, price: 6 },
  ],
};
type Mail = { to: string[]; subject: string; text: string };

export function startMailServer(): void {
  const last = new Map<string, Mail>();
  createServer((req, res) => {
    if (req.method === 'GET') {
      const mail = last.get(new URL(req.url!, 'http://x').searchParams.get('to') ?? '');
      return void res.writeHead(mail ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(mail ?? null));
    }
    if (req.url === '/ai') {
      const answer = JSON.stringify({ choices: [{ message: { content: JSON.stringify(RECEIPT) } }] });
      return void setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end(answer), 1200);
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
