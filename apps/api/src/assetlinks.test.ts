import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './test-helpers.ts';

test('assetlinks.json: 404 sen configurar; con paquete e huellas, a declaración da TWA', async () => {
  const t = startTestApp();
  const get = () => t.client().req('GET', '/.well-known/assetlinks.json');
  try {
    assert.equal((await get()).status, 404);
    t.env.ANDROID_PACKAGE = 'gal.colegas.app';
    t.env.ANDROID_CERT_SHA256 = 'aa:bb , CC:DD';
    const { status, json } = await get();
    assert.equal(status, 200);
    assert.deepEqual(json, [{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: 'gal.colegas.app', sha256_cert_fingerprints: ['AA:BB', 'CC:DD'] },
    }]);
  } finally {
    t.close();
  }
});
