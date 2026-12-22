import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_MESSAGE_BODY, MAX_MESSAGE_TITLE, validateAdminMessage } from '../core/index.ts';
import {
  DEFAULT_VPN_FILE_NAME,
  isWgEndpoint,
  MAX_VPN_CONFIG_BYTES,
  MAX_VPN_LINKS,
  MAX_VPN_NOTES,
  safeHttpsUrl,
  sanitizeVpnFileName,
  validateVpnConfig,
  validateVpnExtras,
  WG_KEY_RE,
} from './index.ts';

const key = (fill: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)));
const PRIV = key(1);
const PUB = key(2);
const conf = (iface = `PrivateKey = ${PRIV}\nAddress = 10.0.0.2/32\nDNS = 1.1.1.1`, peers = [`PublicKey = ${PUB}\nEndpoint = vpn.example.com:51820\nAllowedIPs = 0.0.0.0/0`]) =>
  `# Cliente\n[Interface]\n${iface}\n${peers.map((p) => `\n[Peer]\n${p}\n`).join('')}`;

const message = (raw: unknown) => {
  const r = validateVpnConfig(raw);
  assert.equal(r.ok, false, JSON.stringify(raw));
  if (r.ok) throw new Error('unreachable');
  assert.equal(r.error.code, 'invalid_vpn_config');
  assert.equal(r.error.field, 'config');
  return r.error.message('gl');
};

test('VPN: claves WireGuard (base64 de 32 bytes)', () => {
  assert.ok(WG_KEY_RE.test(PRIV));
  for (let i = 0; i < 50; i++) assert.ok(WG_KEY_RE.test(btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))));
  assert.ok(!WG_KEY_RE.test(btoa(String.fromCharCode(...new Uint8Array(31)))), '31 bytes');
  assert.ok(!WG_KEY_RE.test(btoa(String.fromCharCode(...new Uint8Array(33)))), '33 bytes');
  assert.ok(!WG_KEY_RE.test(PRIV.slice(0, -2) + 'B='), 'bits sobrantes');
  assert.ok(!WG_KEY_RE.test(PRIV.replace('=', '')), 'sin relleno');
  assert.ok(!WG_KEY_RE.test(PRIV.replaceAll('A', '-')), 'base64url');
});

test('VPN: endpoints host:porto', () => {
  for (const ok of ['vpn.example.com:51820', '1.2.3.4:1', '[2001:db8::1]:51820', 'localhost:65535']) assert.ok(isWgEndpoint(ok), ok);
  for (const bad of ['vpn.example.com', 'vpn.example.com:0', 'vpn.example.com:65536', 'a..b:1', '-a.com:1', 'a b:1', '[::1]', 'x:1:2', ':51820']) {
    assert.ok(!isWgEndpoint(bad), bad);
  }
});

test('VPN: nombre de archivo saneado', () => {
  assert.equal(sanitizeVpnFileName('wg0.conf'), 'wg0.conf');
  assert.equal(sanitizeVpnFileName(' casa_2-b.conf '), 'casa_2-b.conf');
  for (const bad of [undefined, 3, '', 'wg0', 'wg0.txt', '../x.conf', 'a b.conf', 'a"b.conf', '.conf', '.hidden.conf', 'ñ.conf', `${'a'.repeat(60)}.conf`]) {
    assert.equal(sanitizeVpnFileName(bad), DEFAULT_VPN_FILE_NAME, String(bad));
  }
  assert.equal(sanitizeVpnFileName(`${'a'.repeat(59)}.conf`).length, 64);
});

test('VPN: configuración válida, CRLF normalizado y nombre por defecto', () => {
  const r = validateVpnConfig({ fileName: 'casa.conf', config: conf().replaceAll('\n', '\r\n') });
  assert.ok(r.ok);
  assert.equal(r.value.fileName, 'casa.conf');
  assert.ok(!r.value.config.includes('\r'));
  assert.equal(r.value.config, conf());
  const lower = validateVpnConfig({ config: conf().replace('[Interface]', '[interface]').replace('PrivateKey', 'privatekey'), fileName: 'mal nome' });
  assert.ok(lower.ok);
  assert.equal(lower.value.fileName, DEFAULT_VPN_FILE_NAME);
  assert.ok(validateVpnConfig({ config: `\uFEFF${conf(undefined, [`PublicKey = ${PUB}\nEndpoint = 1.2.3.4:51820`, `PublicKey = ${PRIV}\nEndpoint = [::1]:1 # outro`])}` }).ok);
});

test('VPN: mensajes que dicen qué falta', () => {
  assert.match(message({}), /Falta o contido/);
  assert.match(message({ config: '   ' }), /Falta o contido/);
  assert.match(message({ config: conf() + '\0' }), /bytes nulos/);
  assert.match(message({ config: conf() + '\uD800' }), /UTF-8/);
  assert.match(message({ config: conf() + '#'.repeat(MAX_VPN_CONFIG_BYTES) }), /8 KB/);
  assert.ok(validateVpnConfig({ config: conf() + '#'.repeat(MAX_VPN_CONFIG_BYTES - new TextEncoder().encode(conf()).length) }).ok, 'justo 8 KB');
  assert.match(message({ config: `PrivateKey = ${PRIV}\n` + conf() }), /Liña 1/);
  assert.match(message({ config: conf() + '\n[Extra]\nA = b' }), /Sección descoñecida \[extra\]/);
  assert.match(message({ config: `[Peer]\nPublicKey = ${PUB}\nEndpoint = a.b:1` }), /Falta a sección \[Interface\]/);
  assert.match(message({ config: conf() + conf() }), /unha sección \[Interface\]/);
  assert.match(message({ config: conf('Address = 10.0.0.2/32') }), /Falta PrivateKey en \[Interface\]/);
  assert.match(message({ config: conf(`PrivateKey = abc\nAddress = 10.0.0.2/32`) }), /PrivateKey .*base64 de 32 bytes/);
  assert.match(message({ config: conf(`PrivateKey = ${PRIV}`) }), /Falta Address en \[Interface\]/);
  assert.match(message({ config: conf(undefined, []) }), /Falta polo menos unha sección \[Peer\]/);
  assert.match(message({ config: conf(undefined, ['Endpoint = a.b:1']) }), /Falta PublicKey en \[Peer\]/);
  assert.match(message({ config: conf(undefined, [`PublicKey = ${PUB}`]) }), /Falta Endpoint en \[Peer\]/);
  assert.match(message({ config: conf(undefined, [`PublicKey = ${PUB}\nEndpoint = a.b`]) }), /Endpoint de \[Peer\] non é válido/);
  assert.match(message({ config: conf(undefined, [`PublicKey = ${PUB}\nEndpoint = a.b:1`, `PublicKey = x\nEndpoint = a.b:1`]) }), /PublicKey de \[Peer\] n\.º 2/);
});

test('VPN: notas y enlaces', () => {
  for (const ok of ['https://example.com', 'https://wiki.example.com/vpn?x=1#a', 'HTTPS://Example.com:8443/p']) assert.ok(safeHttpsUrl(ok), ok);
  assert.equal(safeHttpsUrl('HTTPS://Example.com/a b'), null, 'espacios');
  for (const bad of ['http://example.com', 'javascript:alert(1)', 'data:text/html,x', 'https://user:pw@example.com', 'https://user@example.com',
    '//example.com', '/perfil', 'ftp://example.com', 'https://', `https://example.com/${'a'.repeat(2048)}`, 3, null]) {
    assert.equal(safeHttpsUrl(bad), null, String(bad));
  }
  const ok = validateVpnExtras({ notes: '  Liña 1\r\nLiña 2 <b>non é HTML</b>  ', links: [{ label: ' Wiki ', url: ' https://wiki.example.com ' }] });
  assert.ok(ok.ok);
  assert.deepEqual(ok.value, { notes: 'Liña 1\nLiña 2 <b>non é HTML</b>', links: [{ label: 'Wiki', url: 'https://wiki.example.com/' }] });
  assert.deepEqual((validateVpnExtras({ notes: '' }) as { value: unknown }).value, { notes: '' }, 'vaciar notas');
  assert.deepEqual((validateVpnExtras({ links: [] }) as { value: unknown }).value, { links: [] });
  assert.ok(validateVpnExtras({ notes: 'ñ'.repeat(MAX_VPN_NOTES) }).ok, '2000 caracteres (no bytes)');
  const err = (raw: unknown) => {
    const r = validateVpnExtras(raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
    return r.ok ? null : r.error;
  };
  assert.equal(err({})!.code, 'invalid_vpn_notes');
  assert.equal(err({ notes: 'x'.repeat(MAX_VPN_NOTES + 1) })!.field, 'notes');
  assert.equal(err({ notes: 3 })!.code, 'invalid_vpn_notes');
  assert.equal(err({ notes: 'a\0' })!.code, 'invalid_vpn_notes');
  assert.equal(err({ links: 'x' })!.code, 'invalid_vpn_links');
  assert.match(err({ links: Array(MAX_VPN_LINKS + 1).fill({ label: 'a', url: 'https://a.b' }) })!.message('gl'), /Como moito 10/);
  assert.equal(err({ links: [{ label: '', url: 'https://a.b' }] })!.field, 'links[0].label');
  assert.equal(err({ links: [{ label: 'x'.repeat(61), url: 'https://a.b' }] })!.field, 'links[0].label');
  assert.equal(err({ links: [{ label: 'a', url: 'https://a.b' }, { label: 'b', url: 'javascript:alert(1)' }] })!.field, 'links[1].url');
  assert.match(err({ links: [{ label: 'a', url: 'http://a.b' }] })!.message('gl'), /https:\/\//);
});

test('avisos del admin: validación', () => {
  const ok = validateAdminMessage({ userIds: 'all', title: ' Ola ', body: ' a\r\nb ' });
  assert.ok(ok.ok);
  assert.deepEqual(ok.value, { userIds: 'all', title: 'Ola', body: 'a\nb' });
  assert.ok(validateAdminMessage({ userIds: [1, 2], title: 't'.repeat(MAX_MESSAGE_TITLE), body: 'ñ'.repeat(MAX_MESSAGE_BODY) }).ok);
  const code = (raw: unknown) => {
    const r = validateAdminMessage(raw);
    return r.ok ? null : r.error.code;
  };
  for (const userIds of [undefined, [], [0], [1, 1], ['1'], 'todos', Array.from({ length: 501 }, (_, i) => i + 1)]) {
    assert.equal(code({ userIds, title: 't', body: 'b' }), 'invalid_recipients', JSON.stringify(userIds));
  }
  assert.equal(code({ userIds: 'all', title: ' ', body: 'b' }), 'invalid_title');
  assert.equal(code({ userIds: 'all', title: 't'.repeat(MAX_MESSAGE_TITLE + 1), body: 'b' }), 'invalid_title');
  assert.equal(code({ userIds: 'all', title: 't', body: '' }), 'invalid_body');
  assert.equal(code({ userIds: 'all', title: 't', body: 'b'.repeat(MAX_MESSAGE_BODY + 1) }), 'invalid_body');
});
