import { TERMS_VERSION, formatCents } from '@colegas/shared';
import { createApp } from './app.ts';
import { toHex } from './core/crypto.ts';
import type { AppEnv } from './core/context.ts';
import type { Kv } from './core/backup.ts';
import type { AppModule } from './core/module.ts';
import type { FileStore } from './core/files.ts';
import { openTestDb } from './test-d1.ts';
import type { FetchFn } from './core/webpush.ts';

export const BASE = 'http://localhost';

export type TestEnv = {
  env: AppEnv;
  clock: { now: Date };
  close: () => void;
  client: () => Client;
  /** Espera a lo lanzado con waitUntil (envío push tras la respuesta). */
  flush: () => Promise<void>;
  /** Ejecuta el handler scheduled (cron). */
  cron: () => Promise<void>;
  db: ReturnType<typeof openTestDb>;
  kv: MemoryKv;
  files: MemoryFiles;
  /** Emails enviados, del más antiguo al más reciente. */
  mails: TestMail[];
};

/** Importe tal como sale en los avisos en gallego, el idioma por defecto de los tests. */
export const eur = (cents: number): string => formatCents(cents, 'gl');

export type TestMail = { to: string[]; subject: string; text: string; html: string };
export const codeOf = (m: TestMail): string => /\d{6}/.exec(m.text)![0];
export const linkTokenOf = (m: TestMail): string => /#t=([\w-]+)/.exec(m.text)![1]!;

export type TestOptions = {
  vapid?: { publicKey: string; privateKey: string };
  pushFetch?: FetchFn;
  pushTimeoutMs?: number;
  mailFetch?: FetchFn;
  githubFetch?: FetchFn;
  modules?: readonly AppModule[];
};

/** La misma factoría que exporta worker.ts, con reloj inyectado, D1 sobre node:sqlite y ASSETS falso. */
export function startTestApp(start = '2026-12-15T12:00:00Z', rateLimit = 1000, opts: TestOptions = {}): TestEnv {
  const db = openTestDb();
  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const clock = { now: new Date(start) };
  const mails: TestMail[] = [];
  const worker = createApp({
    now: () => clock.now, rateLimit,
    mailFetch: opts.mailFetch ?? (async (req) => {
      mails.push(await req.json() as TestMail);
      return Response.json({ id: 'x' });
    }),
    ...(opts.githubFetch ? { githubFetch: opts.githubFetch } : {}),
    ...(opts.modules ? { modules: opts.modules } : {}),
    ...(opts.pushFetch ? { pushFetch: opts.pushFetch } : {}),
    ...(opts.pushTimeoutMs ? { pushTimeoutMs: opts.pushTimeoutMs } : {}),
  });
  const kv = new MemoryKv();
  const files = new MemoryFiles();
  const env: AppEnv = {
    DB: db,
    BACKUPS: kv,
    FILES: files,
    ASSETS: { fetch: async (req) => new Response(`asset ${new URL(req.url).pathname}`, { headers: { 'content-type': 'text/html' } }) },
    COLEGAS_SECRET: secret,
    RESEND_API_KEY: 're_test',
    MAIL_FROM: 'Colegas <acceso@example.com>',
  };
  if (opts.vapid) {
    env.VAPID_PUBLIC_KEY = opts.vapid.publicKey;
    env.VAPID_PRIVATE_KEY = opts.vapid.privateKey;
    env.VAPID_SUBJECT = 'mailto:test@example.com';
  }
  const people: People = new Map();
  const waiting: Promise<unknown>[] = [];
  const exec = { waitUntil: (p: Promise<unknown>) => void waiting.push(p) };
  const fetch = (req: Request) => worker.fetch(req, env, exec);
  const flush = async () => {
    while (waiting.length > 0) await waiting.shift();
  };
  return {
    env, clock, db, kv, files, mails, flush,
    client: () => new Client(fetch, mails, people),
    cron: () => worker.scheduled({}, env, exec).then(flush),
    close: () => db.close(),
  };
}

/** Quién es cada id y con qué cliente entró por última vez. */
type People = Map<number, { username: string; client: Client }>;

/** Cliente con su propia cookie de sesión que llama directamente a worker.fetch. */
export class Client {
  #fetch: (req: Request) => Promise<Response>;
  #mails: TestMail[];
  #people: People;
  cookie = '';
  constructor(fetch: (req: Request) => Promise<Response>, mails: TestMail[], people: People) {
    this.#fetch = fetch;
    this.#mails = mails;
    this.#people = people;
  }

  /**
   * Crea o edita un producto y hace que los invitados acepten (regla 35), para los tests que parten de participantes ya
   * dentro. Devuelve la respuesta con el detalle final. Los tests de invitaciones usan post/patch.
   */
  async saveProduct(method: 'POST' | 'PATCH', path: string, body: { shares?: unknown[] } & Record<string, unknown>) {
    const shares = (body.shares as { userId: number }[] | undefined)?.map((s) => ({ username: this.#people.get(s.userId)?.username, ...s }));
    const r = await this.req(method, path, { ...body, shares });
    if (r.status >= 400) return r;
    for (const i of r.json.invited as { id: number; user: { id: number } }[]) {
      const a = await this.#people.get(i.user.id)!.client.post(`/api/invitations/${i.id}/accept`);
      if (a.status !== 200) throw new Error(`accept: ${a.status} ${JSON.stringify(a.json)}`);
    }
    return { ...r, json: (await this.get(`/api/products/${r.json.id}`)).json };
  }

  /** Invita a un calendario o bote y acepta cada uno. */
  async addMembers(path: string, ...ids: number[]): Promise<void> {
    for (const id of ids) {
      const { username, client } = this.#people.get(id)!;
      const r = await this.post(`${path}/members`, { username });
      if (r.status !== 201) throw new Error(`invite: ${r.status} ${JSON.stringify(r.json)}`);
      const invite = r.json.invited.find((i: { user: { id: number } }) => i.user.id === id);
      await client.post(`/api/invitations/${invite.id}/accept`);
    }
  }

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; res: Response }> {
    const h: Record<string, string> = { ...headers };
    let payload: string | Uint8Array | undefined;
    if (this.cookie) h.cookie = this.cookie;
    if (body instanceof Uint8Array) {
      h['content-type'] ??= 'image/webp';
      payload = body;
    } else if (body !== undefined || method === 'POST' || method === 'PATCH' || method === 'PUT') {
      h['content-type'] ??= 'application/json';
      if (body !== undefined) payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await this.#fetch(new Request(BASE + path, { method, headers: h, body: payload }));
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const value = setCookie.split(';')[0]!;
      this.cookie = value.endsWith('=') ? '' : value;
    }
    const text = await res.text();
    const json = res.headers.get('content-type')?.includes('json') && text ? JSON.parse(text) : text;
    const user = json?.user;
    if (res.ok && user && (path === '/api/auth/register' || path === '/api/auth/email/verify')) this.#people.set(user.id, { username: user.username, client: this });
    return { status: res.status, json, res };
  }

  /** Respuesta sin leer el cuerpo (descargas binarias). */
  raw(method: string, path: string): Promise<Response> {
    return this.#fetch(new Request(BASE + path, { method, headers: this.cookie ? { cookie: this.cookie } : {} }));
  }

  get = (path: string) => this.req('GET', path);
  post = (path: string, body?: unknown) => this.req('POST', path, body);
  patch = (path: string, body?: unknown) => this.req('PATCH', path, body);
  put = (path: string, body?: unknown) => this.req('PUT', path, body);
  del = (path: string) => this.req('DELETE', path);

  /** Verifica `email` desde una IP propia (y, si ya tiene cuenta, acepta las condiciones) y devuelve la respuesta de /auth/email/verify. */
  async verifyEmail(email: string, acceptTerms = true) {
    const headers = { 'cf-connecting-ip': `test-${crypto.randomUUID()}` };
    const start = await this.req('POST', '/api/auth/email/start', { email }, headers);
    if (start.status !== 200) return start;
    const r = await this.req('POST', '/api/auth/email/verify', { challenge: start.json.challenge, code: codeOf(this.#mails.at(-1)!) }, headers);
    if (r.status === 200 && r.json.user && acceptTerms) await this.post('/api/me/terms', { version: TERMS_VERSION });
    return r;
  }

  async signUp(username: string, email = `${crypto.randomUUID()}@example.com`) {
    const v = await this.verifyEmail(email);
    return v.status === 200 ? this.post('/api/auth/register', { username, ticket: v.json.ticket, terms: TERMS_VERSION }) : v;
  }

  /** Cuenta nueva con sesión abierta. */
  async register(username: string, email = `${username.toLowerCase()}@example.com`): Promise<{ id: number; email: string }> {
    const r = await this.signUp(username, email);
    if (r.status !== 201) throw new Error(`register ${username}: ${r.status} ${JSON.stringify(r.json)}`);
    return { id: r.json.user.id, email };
  }
}

/** WebP mínimo válido para las cabeceras que comprobamos. */
export function fakeWebp(size = 64): Uint8Array {
  const buf = new Uint8Array(size);
  const ascii = (s: string, at: number) => buf.set(Array.from(s, (c) => c.charCodeAt(0)), at);
  ascii('RIFF', 0);
  new DataView(buf.buffer).setUint32(4, size - 8, true);
  ascii('WEBP', 8);
  return buf;
}

/** Workers KV en memoria: get/put/delete/list con metadata, en orden de clave y paginado como KV. */
export class MemoryKv implements Kv {
  store = new Map<string, { value: Uint8Array; metadata: unknown; expirationTtl: number | undefined }>();
  pageSize: number;
  constructor(pageSize = 1000) {
    this.pageSize = pageSize;
  }

  async get(key: string, _type: 'arrayBuffer'): Promise<ArrayBuffer | null> {
    const e = this.store.get(key);
    return e ? e.value.slice().buffer : null;
  }

  async put(key: string, value: Uint8Array, options?: { metadata?: unknown; expirationTtl?: number }): Promise<void> {
    this.store.set(key, { value: new Uint8Array(value), metadata: options?.metadata, expirationTtl: options?.expirationTtl });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async list<M = unknown>(options: { prefix?: string; cursor?: string } = {}) {
    const names = [...this.store.keys()].filter((k) => k.startsWith(options.prefix ?? '')).sort();
    const start = options.cursor ? Number(options.cursor) : 0;
    const page = names.slice(start, start + this.pageSize);
    const done = start + this.pageSize >= names.length;
    return {
      keys: page.map((name) => ({ name, metadata: this.store.get(name)!.metadata as M })),
      list_complete: done,
      ...(done ? {} : { cursor: String(start + this.pageSize) }),
    };
  }
}

/** R2 en memoria. */
export class MemoryFiles implements FileStore {
  store = new Map<string, { value: Uint8Array; type: string | undefined }>();

  async get(key: string) {
    const e = this.store.get(key);
    if (!e) return null;
    return { body: new Blob([e.value.slice()]).stream(), httpMetadata: { contentType: e.type } };
  }

  async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
    this.store.set(key, { value: new Uint8Array(value), type: options?.httpMetadata?.contentType });
  }

  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.store.delete(k);
  }
}
