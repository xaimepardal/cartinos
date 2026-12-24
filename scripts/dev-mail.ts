// Resend de mentira para desarrollo: escribe los emails en la consola y devuelve el último en GET /?to=<email>. En POST /ai, Workers AI:
// siempre lee el mismo ticket. En GET /releases, las releases de GitHub.
import { createServer } from 'node:http';

export const MAIL_PORT = 8788;
const RECEIPT = {
  title: 'Taberna do Porto', date: new Date().toISOString().slice(0, 10), total: 47,
  items: [
    { name: 'Polbo á feira', quantity: 1, price: 16.5 }, { name: 'Pementos de Padrón', quantity: 1, price: 8 },
    { name: 'Croquetas', quantity: 1, price: 9 }, { name: 'Cervexa', quantity: 3, price: 7.5 }, { name: 'Tarta de Santiago', quantity: 1, price: 6 },
  ],
};
const RELEASE = {
  tag_name: 'v1.1.0', html_url: 'https://github.com/xaimepardal/colegas-app/releases', published_at: '2026-01-01T00:00:00Z',
  body: `## Galego
### Botes
- **Le o ticket cunha foto**: a IA saca os produtos e os prezos.
- Cada quen escolle o seu e a conta sae soa.

### Avisos
- Elixe cales queres recibir no [perfil](https://colegasapp.com/perfil).

## Español
### Botes
- **Lee el ticket con una foto**: la IA saca los productos y los precios.
- Cada uno elige lo suyo y la cuenta sale sola.

### Avisos
- Elige cuáles quieres recibir en el [perfil](https://colegasapp.com/perfil).

## English
### Pots
- **Read a receipt from a photo**: AI picks out the items and prices.
- Everyone chooses what they had and the maths is done for you.

### Notifications
- Choose which ones you get in your [profile](https://colegasapp.com/perfil).
`,
};
type Mail = { to: string[]; subject: string; text: string };

export function startMailServer(): void {
  const last = new Map<string, Mail>();
  createServer((req, res) => {
    if (req.url === '/releases') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([RELEASE]));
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
