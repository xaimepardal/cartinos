import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { openDb, type Db } from './db.ts';

export type TestEnv = {
  base: string;
  db: Db;
  clock: { now: Date };
  close: () => Promise<void>;
  client: () => Client;
};

export async function startTestServer(start = '2026-12-15T12:00:00Z', rateLimit = 1000): Promise<TestEnv> {
  const db = openDb(':memory:');
  const clock = { now: new Date(start) };
  const server: Server = createServer(createApp({ db, now: () => clock.now, secret: randomBytes(32), publicUrl: 'http://localhost:4321', rateLimit }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    db,
    clock,
    client: () => new Client(base),
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => {
          db.close();
          r();
        });
      }),
  };
}

/** Cliente fetch con su propia cookie de sesión. */
export class Client {
  base: string;
  cookie = '';
  constructor(base: string) {
    this.base = base;
  }

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; res: Response }> {
    const init: RequestInit = { method, headers: { ...headers } };
    const h = init.headers as Record<string, string>;
    if (this.cookie) h.cookie = this.cookie;
    if (body instanceof Uint8Array) {
      h['content-type'] ??= 'image/webp';
      init.body = body;
    } else if (body !== undefined || method === 'POST' || method === 'PATCH' || method === 'PUT') {
      h['content-type'] ??= 'application/json';
      if (body !== undefined) init.body = JSON.stringify(body);
    }
    const res = await fetch(this.base + path, init);
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const value = setCookie.split(';')[0]!;
      this.cookie = value.endsWith('=') ? '' : value;
    }
    const text = await res.text();
    const json = res.headers.get('content-type')?.includes('json') && text ? JSON.parse(text) : text;
    return { status: res.status, json, res };
  }

  get = (path: string) => this.req('GET', path);
  post = (path: string, body?: unknown) => this.req('POST', path, body);
  patch = (path: string, body?: unknown) => this.req('PATCH', path, body);
  put = (path: string, body?: unknown) => this.req('PUT', path, body);
  del = (path: string) => this.req('DELETE', path);

  async register(username: string): Promise<{ id: number; key: string }> {
    const r = await this.post('/api/auth/register', { username });
    if (r.status !== 201) throw new Error(`register ${username}: ${r.status} ${JSON.stringify(r.json)}`);
    return { id: r.json.user.id, key: new URL(r.json.accessLink).hash.replace('#k=', '') };
  }
}

/** WebP mínimo válido para las cabeceras que comprobamos. */
export function fakeWebp(size = 64): Uint8Array {
  const buf = Buffer.alloc(size);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(size - 8, 4);
  buf.write('WEBP', 8, 'latin1');
  return buf;
}
