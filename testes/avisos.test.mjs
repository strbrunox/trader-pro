import test from 'node:test';
import assert from 'node:assert/strict';
import { rodada } from '../supabase/functions/ao-vivo/motor.js';
import { resultado, resultadoFinal, lerOdds, lerJogo, decidir } from '../supabase/functions/ao-vivo/regras.js';

const st = (id, alvo, chutes, xg) => ({ team: { id }, statistics: [{ type: 'Shots on Goal', value: alvo }, { type: 'Total Shots', value: chutes }, { type: 'expected_goals', value: xg }, { type: 'Ball Possession', value: '50%' }] });
const fx = (min, gols, s, short = min > 45 ? '2H' : '1H') => ({ fixture: { id: 9, status: { short, elapsed: min } }, league: { country: 'X', name: 'Liga' }, teams: { home: { id: 1, name: 'Casa' }, away: { id: 2, name: 'Fora' } }, goals: { home: gols[0], away: gols[1] }, score: { fulltime: short === 'FT' ? { home: gols[0], away: gols[1] } : {} }, statistics: s });
const od = (h, d, a, x = {}) => ({ fixture: { id: 9 }, status: { stopped: false, blocked: false, finished: false, ...x }, update: new Date().toISOString(), odds: [{ id: 59, name: 'Fulltime Result', values: [['Home', h], ['Draw', d], ['Away', a]].map(([value, odd]) => ({ value, odd: String(odd), suspended: false })) }] });

function mundo() {
  const av = [], msgs = [], fotos = [], w = { f: null, o: null, sumiu: false, calls: [] };
  w.db = {
    abertos: async () => av.filter(a => a.status !== 'fechado').map(a => ({ ...a })), semDados: async () => new Set(), jaAvisados: async () => new Set(av.map(a => a.fid)),
    fotoAntes: async (id, m) => { const f = fotos.filter(x => x.stats && x.min >= m - 18 && x.min <= m - 8).pop(); return f ? { min: f.min, ...f.stats } : null; },
    foto: async (fid, min, stats) => { fotos.push({ fid, min, stats }); },
    historico: async r => { const f = av.filter(a => a.regra === r && a.status === 'fechado'); return { n: f.length, g: f.filter(a => a.resultado > 0).length, r: f.filter(a => a.resultado < 0).length, soma: f.reduce((s, a) => s + a.resultado, 0) }; },
    mudar: async (id, m) => Object.assign(av.find(a => a.id === id), m), novo: async a => { av.push({ id: av.length + 1, status: 'aberto', ...a }); return true; },
  };
  w.passo = (f, o, sumiu) => rodada({ db: w.db, avisar: async m => { msgs.push(m); }, api: async p => { w.calls.push(p); return p.startsWith('/odds') ? (o ? [o] : []) : p.includes('live') && sumiu ? [] : [f]; } });
  return Object.assign(w, { av, msgs });
}
const bons = [st(1, 3, 7, '0.7'), st(2, 2, 5, '0.4')];

test('contra o empate: entra, sai no gol, registra green', async () => {
  const w = mundo();
  await w.passo(fx(42, [0, 0], bons), od(2, 3.4, 4));
  assert.equal(w.av.length, 1); assert.equal(w.av[0].limite, 3.57); assert.match(w.msgs[0].titulo, /TESTE/); assert.match(w.msgs[0].msg, /odd até 3,57/);
  await w.passo(fx(50, [1, 0], bons), od(2, 3.4, 4, { stopped: true }));
  assert.match(w.msgs[1].titulo, /^SAIR/); assert.equal(w.av[0].status, 'saindo');
  await w.passo(fx(51, [1, 0], bons), od(1.4, 5, 9));
  assert.equal(w.av[0].status, 'fechado'); assert.ok(w.av[0].resultado > 0); assert.match(w.msgs[2].titulo, /^GREEN/); assert.match(w.msgs[2].msg, /1 aviso fechado, 1 green, 0 red/);
});
test('0x0 aos 75 sai por tempo e registra red', async () => {
  const w = mundo();
  await w.passo(fx(42, [0, 0], bons), od(2, 3.4, 4)); await w.passo(fx(75, [0, 0], bons), od(3, 1.9, 5));
  assert.equal(w.av[0].status, 'fechado'); assert.ok(w.av[0].resultado < 0 && w.av[0].resultado > -1); assert.match(w.msgs.at(-1).titulo, /^RED/);
});
test('gol anulado reabre', async () => {
  const w = mundo();
  await w.passo(fx(42, [0, 0], bons), od(2, 3.4, 4)); await w.passo(fx(50, [1, 0], bons), null); await w.passo(fx(52, [0, 0], bons), od(2, 3.3, 4));
  assert.equal(w.av[0].status, 'aberto'); assert.match(w.msgs.at(-1).titulo, /Gol anulado/);
});
test('jogo que some e termina 0x0 vira red cheio', async () => {
  const w = mundo();
  await w.passo(fx(42, [0, 0], bons), od(2, 3.4, 4)); await w.passo(fx(90, [0, 0], bons, 'FT'), null, true);
  assert.equal(w.av[0].resultado, -1);
});
test('odd parada logo após o gol não vira resultado', async () => {
  const w = mundo();
  await w.passo(fx(42, [0, 0], bons), od(2, 3.4, 4)); await w.passo(fx(50, [1, 0], bons), od(2, 3.4, 4));
  assert.equal(w.av[0].status, 'saindo');
});
test('não avisa: sem estatística, poucos chutes, odd alta, mercado parado, intervalo', async () => {
  for (const [f, o] of [[fx(42, [0, 0], []), od(2, 3.4, 4)], [fx(42, [0, 0], [st(1, 1, 3), st(2, 0, 2)]), od(2, 3.4, 4)], [fx(42, [0, 0], bons), od(1.3, 4.6, 9)], [fx(25, [0, 0], bons), od(2, 3.8, 4)], [fx(42, [0, 0], bons), od(2, 3.4, 4, { blocked: true })], [fx(45, [0, 0], bons, 'HT'), od(2, 3.4, 4)]]) {
    const w = mundo(); await w.passo(f, o); assert.equal(w.av.length, 0);
  }
});
test('pressão precisa de foto de antes e do time certo', () => {
  const j = lerJogo(fx(66, [1, 1], [st(1, 1, 4), st(2, 5, 12)])), o = lerOdds(od(4, 3, 2.2));
  assert.equal(decidir(j, o, null).length, 0);
  const a = decidir(j, o, { min: 56, chutes: [4, 7] });
  assert.equal(a[0].regra, 'pressao'); assert.equal(a[0].sel, 'fora'); assert.equal(a[0].limite, 2.09);
});
test('contas', () => {
  const lay = { lado: 'contra', sel: 'empate', limite: 3 }, back = { lado: 'favor', sel: 'casa', limite: 2 };
  assert.equal(resultadoFinal(lay, [1, 1]), -1); assert.equal(resultadoFinal(lay, [1, 0]), 0.4738);
  assert.equal(resultadoFinal(back, [1, 0]), 0.9475); assert.equal(resultadoFinal(back, [0, 0]), -1);
  assert.ok(resultado(lay, 3) < 0); assert.ok(resultado(back, 2) < 0); assert.ok(resultado(lay, 1.01) >= -1);
  assert.equal(lerOdds({ ...od(2, 3, 4), update: '2020-01-01T00:00:00Z' }), null);
});
test('sem jogo na janela gasta 1 consulta só', async () => { const w = mundo(); await w.passo(fx(5, [0, 0], bons), od(2, 3, 4)); assert.equal(w.calls.length, 1); });
