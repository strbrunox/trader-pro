import test from 'node:test';
import assert from 'node:assert/strict';
import { comparar } from '../supabase/functions/ao-segue/seguir.js';
const T = Date.parse('2026-01-01T20:00:00Z');
const fx = (st, min, gols, real, events = []) => ({ fixture: { date: new Date(T - real * 60000).toISOString(), status: { short: st, elapsed: min } }, teams: { home: { id: 1, name: 'Casa' }, away: { id: 2, name: 'Fora' } }, goals: { home: gols[0], away: gols[1] }, score: { fulltime: { home: st === 'FT' ? gols[0] : null, away: st === 'FT' ? gols[1] : null } }, events, statistics: [] });
const a0 = { st: 'HT', gols: [0, 0], vermelhos: [0, 0], nota: 'Nota.' };
const t = (a, f) => comparar(a, f, T).msgs.map(m => m.titulo);
test('primeira leitura não avisa', () => assert.deepEqual(t({ gols: null }, fx('HT', 45, [1, 0], 50)), []));
test('gol, gol anulado, expulsão, 2º tempo e fim', () => {
  assert.deepEqual(t(a0, fx('2H', 50, [0, 1], 66)), ['GOL do Fora · Casa 0 x 1 Fora', 'Começou o 2º tempo · Casa 0 x 1 Fora']);
  assert.deepEqual(t({ ...a0, st: '2H', gols: [0, 1] }, fx('2H', 52, [0, 0], 68)), ['Gol anulado · Casa 0 x 0 Fora']);
  assert.deepEqual(t({ ...a0, st: '2H' }, fx('2H', 60, [0, 0], 76, [{ team: { id: 1 }, type: 'Card', detail: 'Red Card' }, { team: { id: 2 }, type: 'Card', detail: 'Yellow Card' }])), ['Expulsão no Casa · Casa 0 x 0 Fora']);
  const r = comparar({ ...a0, st: '2H' }, fx('FT', 90, [0, 0], 110), T); assert.equal(r.novo.fim, true); assert.match(r.msgs[0].titulo, /^FIM/); assert.match(r.msgs[0].msg, /Nota\./);
});
test('fim impossível não encerra', () => { const r = comparar(a0, fx('FT', 90, [0, 0], 50), T); assert.equal(r.novo.fim, false); assert.equal(r.msgs.length, 0); assert.equal(r.novo.min, 45); });
test('sem novidade fica quieto', () => assert.deepEqual(t({ ...a0, st: '2H' }, fx('2H', 60, [0, 0], 76)), []));
