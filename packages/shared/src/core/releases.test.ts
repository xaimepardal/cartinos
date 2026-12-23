import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, releaseLangs, releaseText } from './releases.ts';

test('releaseText: apartado de cada idioma, lo común y qué se ve si falta', () => {
  const body = 'Colegas 1.1\r\n\r\n## Galego\r\nOla\r\n\r\n## Outro título\r\n- a\r\n\r\n## English\r\nHi';
  assert.deepEqual(releaseLangs(body), ['gl', 'en']);
  assert.equal(releaseText(body, 'gl'), 'Colegas 1.1\n\nOla\n\n## Outro título\n- a');
  assert.equal(releaseText(body, 'es'), 'Colegas 1.1\n\nHi');
  assert.deepEqual(releaseLangs('## Changes\n- a'), []);
  assert.equal(releaseText('## Changes\n- a', 'gl'), '## Changes\n- a');
});

test('parseMarkdown: formato básico; el resto es texto', () => {
  assert.deepEqual(parseMarkdown('<!-- auto -->\n### Botes ###\nUnha\nliña\n\n- **Novo:** `apk`\n  segue\n- [web](https://a.gal/x)\n\n1. un\n\n<b>x</b> [m](javascript:alert)'), [
    { type: 'heading', content: [{ text: 'Botes' }] },
    { type: 'paragraph', content: [{ text: 'Unha\nliña' }] },
    { type: 'list', ordered: false, items: [
      [{ text: 'Novo:', bold: true }, { text: ' ' }, { text: 'apk', code: true }, { text: ' segue' }],
      [{ text: 'web', href: 'https://a.gal/x' }],
    ] },
    { type: 'list', ordered: true, items: [[{ text: 'un' }]] },
    { type: 'paragraph', content: [{ text: '<b>x</b> [m](javascript:alert)' }] },
  ]);
  assert.deepEqual(parseMarkdown('**Full Changelog**: https://a.gal/b.'), [
    { type: 'paragraph', content: [{ text: 'Full Changelog', bold: true }, { text: ': ' }, { text: 'https://a.gal/b', href: 'https://a.gal/b' }, { text: '.' }] },
  ]);
});
