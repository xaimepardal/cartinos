import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base64url } from './core/crypto.ts';
import { decryptAsUa, RFC8291 as RFC } from './test-push.ts';
import { b64uDecode, encryptPayload, generateVapidKeys, importVapid, RECORD_SIZE, sendPush, vapidAuthorization } from './core/webpush.ts';

test('aes128gcm: vector de prueba del apéndice A de RFC 8291', async () => {
  const out = await encryptPayload(new TextEncoder().encode(RFC.plaintext), RFC.uaPublic, RFC.auth, {
    serverKeys: { publicRaw: b64uDecode(RFC.asPublic), privateD: b64uDecode(RFC.asPrivate) },
    salt: b64uDecode(RFC.salt),
  });
  assert.equal(base64url(out.subarray(0, 86)), RFC.header, 'cabecera: salt | rs=4096 | idlen=65 | as_public');
  assert.equal(base64url(out.subarray(86)), RFC.ciphertext);
  assert.equal(base64url(out), RFC.body);
  assert.equal(new DataView(out.buffer).getUint32(16), RECORD_SIZE);
});

test('aes128gcm con clave efímera aleatoria se descifra en el lado del navegador', async () => {
  const a = await encryptPayload(new TextEncoder().encode('hola'), RFC.uaPublic, RFC.auth);
  const b = await encryptPayload(new TextEncoder().encode('hola'), RFC.uaPublic, RFC.auth);
  assert.notEqual(base64url(a), base64url(b), 'salt y clave nuevas en cada mensaje');
  assert.equal(await decryptAsUa(a, RFC.uaPublic, RFC.uaPrivate, RFC.auth), 'hola');
});

test('VAPID: JWT ES256 verificable con la clave pública (RFC 8292)', async () => {
  const keys = await generateVapidKeys();
  assert.equal(b64uDecode(keys.publicKey).length, 65);
  assert.equal(b64uDecode(keys.privateKey).length, 32);
  const vapid = await importVapid(keys.publicKey, keys.privateKey, 'mailto:admin@example.com');
  const now = new Date('2026-12-15T12:00:00Z');
  const header = await vapidAuthorization(vapid, 'https://fcm.googleapis.com/fcm/send/abc?x=1', now);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  assert.ok(m, header);
  const [, h, p, sig, k] = m;
  assert.equal(k, keys.publicKey);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64uDecode(h!))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64uDecode(p!))), {
    aud: 'https://fcm.googleapis.com', exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: 'mailto:admin@example.com',
  });
  const pub = await crypto.subtle.importKey('raw', b64uDecode(k!), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const signature = b64uDecode(sig!);
  assert.equal(signature.length, 64, 'firma JWS r|s');
  const data = new TextEncoder().encode(`${h}.${p}`);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, signature, data));
  assert.ok(!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, signature, new TextEncoder().encode(`${h}.x`))));
});

test('sendPush: cabeceras y clasificación de respuestas', async () => {
  const seen: Request[] = [];
  const statuses = [201, 410, 404, 400, 503];
  const fetchFn = async (req: Request) => {
    seen.push(req);
    return new Response(null, { status: statuses[seen.length - 1] });
  };
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/s1', p256dh: RFC.uaPublic, auth: RFC.auth };
  const results = [];
  for (let i = 0; i < statuses.length; i++) results.push(await sendPush(fetchFn, sub, '{"a":1}', 'vapid t=x, k=y'));
  assert.deepEqual(results, ['ok', 'gone', 'gone', 'failed', 'retry']);
  const r = seen[0]!;
  assert.equal(r.method, 'POST');
  assert.equal(r.headers.get('authorization'), 'vapid t=x, k=y');
  assert.equal(r.headers.get('content-encoding'), 'aes128gcm');
  assert.equal(r.headers.get('ttl'), '86400');
  assert.equal(r.headers.get('urgency'), 'normal');
  const body = new Uint8Array(await r.arrayBuffer());
  assert.equal(await decryptAsUa(body, RFC.uaPublic, RFC.uaPrivate, RFC.auth), '{"a":1}');
  assert.equal(await sendPush(async () => { throw new TypeError('network'); }, sub, '{}', 'x'), 'retry');
});
