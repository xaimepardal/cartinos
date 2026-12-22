import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCents, langOfHeader, listJoin, messages, monthLabel, pickLang } from './core/index.ts';

test('idioma del dispositivo: el primero que tiene la app; si no hay ninguno, inglés', () => {
  assert.equal(pickLang(['pt-PT', 'es-MX', 'gl']), 'es');
  assert.equal(pickLang(['fr-FR']), 'en');
  assert.equal(pickLang([]), 'en');
  assert.equal(langOfHeader(null), 'gl');
  assert.equal(langOfHeader('en;q=0.5, gl-ES, es;q=0.8'), 'gl');
  assert.equal(langOfHeader('gl;q=0, es'), 'es');
  assert.equal(langOfHeader('*'), 'en');
});

test('textos con datos en cada idioma', () => {
  const msg = messages({ 'Ola, {name}: {n}': ['Hola, {name}: {n}', 'Hi {name}: {n}'] });
  // Un dato con llaves no se vuelve a interpretar.
  const text = msg('Ola, {name}: {n}', { name: '{n}', n: (lang) => lang });
  assert.deepEqual([text('gl'), text('es'), text('en')], ['Ola, {n}: gl', 'Hola, {n}: es', 'Hi {n}: en']);
});

test('formatos por idioma', () => {
  assert.equal(formatCents(123456, 'es').replace(/\s/g, ' '), '1.234,56 €');
  assert.equal(formatCents(123456, 'en'), '€1,234.56');
  assert.deepEqual([monthLabel('2027-01', 'gl'), monthLabel('2027-01', 'es'), monthLabel('2027-01', 'en')], ['xaneiro de 2027', 'enero de 2027', 'January 2027']);
  assert.deepEqual([listJoin(['Ana', 'Iria'], 'gl'), listJoin(['Ana', 'Iria'], 'es'), listJoin(['Ana', 'Hielo'], 'es'), listJoin(['a', 'b', 'c'], 'en')],
    ['Ana e Iria', 'Ana e Iria', 'Ana y Hielo', 'a, b and c']);
});
