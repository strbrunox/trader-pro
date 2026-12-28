import test from 'node:test';
import assert from 'node:assert/strict';
import { acharJogo, rodada } from '../supabase/functions/ao-vivo/motor.js';
import { resultado, resultadoFinal, lerOdds, lerJogo, decidir } from '../supabase/functions/ao-vivo/regras.js';

const st = (id, alvo, chutes, xg) => ({ team: { id }, statistics: [{ type: 'Shots on Goal', value: alvo }, { type: 'Total Shots', value: chutes }, { type: 'expected_goals', value: xg }, { type: 'Ball Possession', value: '50%' }] });
const fx = (min, gols, s, short = min > 45 ? '2H' : '1H', h) => ({ fixture: { id: 9, status: { short, elapsed: min } }, league: { country: 'X', name: 'Liga' }, teams: { home: { id: 1, name: 'Casa' }, away: { id: 2, name: 'Fora' } }, goals: { home: gols[0], away: gols[1] }, score: { halftime: h || { home: null, away: null }, fulltime: short === 'FT' ? { home: gols[0], away: gols[1] } : {} }, statistics: s });
const od = (h, d, a, x = {}) => ({ fixture: { id: 9 }, status: { stopped: false, blocked: false, finished: false, ...x }, update: new Date().toISOString(), odds: [{ id: 59, name: 'Fulltime Result', values: [['Home', h], ['Draw', d], ['Away', a]].map(([value, odd]) => ({ value, odd: String(odd), suspended: false })) }] });

function mundo() {
  const pres = new Map(), av = [], msgs = [], fotos = [], w = { f: null, o: null, sumiu: false, calls: [] };
  w.db = {
    abertos: async () => av.filter(a => a.status !== 'fechado').map(a => ({ ...a })), fim: async id => { w.fim = id; }, jaAvisados: async () => av.map(a => ({ fid: a.fid, regra: a.regra })),
    fotoAntes: async (id, m) => { const f = fotos.filter(x => x.stats && x.min >= m - 18 && x.min <= m - 8).pop(); return f ? { min: f.min, ...f.stats } : null; },
    foto: async (fid, min, stats) => { fotos.push({ fid, min, stats }); },
    pre: async id => pres.get(id), guardaPre: async (id, p) => { pres.set(id, p); },
    historico: async r => { const f = av.filter(a => a.regra === r && a.status === 'fechado'); return { n: f.length, g: f.filter(a => a.resultado > 0).length, r: f.filter(a => a.resultado < 0).length, soma: f.reduce((s, a) => s + a.resultado, 0) }; },
    mudar: async (id, m) => Object.assign(av.find(a => a.id === id), m), novo: async a => { av.push({ id: av.length + 1, status: 'aberto', ...a }); return true; },
  };
  w.passo = (f, o) => rodada({ gratis: true, escolhidos: w.fim ? [] : [{ fid: 9, ini: new Date(Date.now() - 30 * 60000).toISOString() }], ...w.op, db: w.db, avisar: async m => { msgs.push(m); }, api: async p => { w.calls.push(p); return p.startsWith('/odds?') ? w.pre || [] : p.startsWith('/odds') ? (o ? [o] : []) : [f]; } });
  return Object.assign(w, { av, msgs });
}
const bons = [st(1, 3, 7, '0.7'), st(2, 2, 5, '0.4')];

test('contra o empate: entra, sai no gol, registra green', async () => {
  const w = mundo();
  await w.passo(fx(42, [0, 0], bons), od(2, 3.4, 4));
  assert.equal(w.av.length, 1); assert.equal(w.av[0].limite, 3.57); assert.match(w.msgs[0].titulo, /^ENTRADA \(em avaliação\)/); assert.match(w.msgs[0].msg, /odd até 3,57/);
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
  await w.passo(fx(42, [0, 0], bons), od(2, 3.4, 4)); await w.passo(fx(90, [0, 0], bons, 'FT'), null);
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
test('fora da janela não pede odds, e jogo que não começou não gasta nada', async () => {
  const w = mundo(); await w.passo(fx(5, [0, 0], bons), od(2, 3, 4)); assert.deepEqual(w.calls, ['/fixtures?id=9']);
  const v = mundo(), ini = Date.now() + 60 * 60000; v.op = { escolhidos: [{ fid: 9, ini: new Date(ini).toISOString() }] };
  const x = await v.passo(null, null); assert.equal(v.calls.length, 0); assert.ok(Math.abs(x.proximo - ini - 15 * 60000) < 1000);
});
test('para de gastar depois dos 75 e guarda as últimas consultas pros avisos abertos', async () => {
  const w = mundo(); const x = await w.passo(fx(77, [2, 0], bons), null); assert.equal(w.fim, 9); assert.equal(x.proximo, null);
  const v = mundo(); v.op = { sobra: () => 8 }; await v.passo(fx(40, [0, 0], bons), od(2, 3.4, 4)); assert.equal(v.calls.length, 0);
});
test('aviso até o final só volta perto do apito', async () => {
  const w = mundo(); w.pre = preJogo(1.5, 6); const x = await w.passo(fx(40, [0, 1], amassa), od(3, 3.2, 2.6));
  assert.equal(w.av.length, 1); assert.ok(x.proximo - Date.now() > 70 * 60000);
});
test('placar das odds diferente do jogo: não avisa', async () => {
  const w = mundo(); await w.passo(fx(42, [0, 0], bons), { ...od(2, 3.4, 4), teams: { home: { goals: 1 }, away: { goals: 0 } } }); assert.equal(w.av.length, 0);
});
test('plano pago junta os jogos numa consulta', async () => { const w = mundo(); w.op = { gratis: false }; await w.passo(fx(5, [0, 0], bons), null); assert.deepEqual(w.calls, ['/fixtures?ids=9']); });
test('acha o jogo pelo nome, sem acento e em qualquer ordem', () => {
  const l = [{ fid: 1, casa: 'Maritimo', fora: 'SC Braga' }, { fid: 2, casa: 'GIL Vicente', fora: 'Arouca' }];
  assert.equal(acharJogo(l, 'Marítimo', 'Braga').fid, 1); assert.equal(acharJogo(l, 'Arouca', 'Gil Vicente').fid, 2); assert.equal(acharJogo(l, 'Porto', 'Braga'), null);
});

const preJogo = (h, a) => [{ bookmakers: [[h, a], [h + 0.1, a]].map(([x, y]) => ({ bets: [{ id: 1, values: [{ value: 'Home', odd: String(x) }, { value: 'Away', odd: String(y) }] }] })) }];
const amassa = [st(1, 5, 12, '1.3'), st(2, 1, 3, '0.2')];
test('azarão na frente: avisa, ignora gol no meio e fecha no apito final', async () => {
  const w = mundo(); w.pre = preJogo(1.5, 6);
  await w.passo(fx(40, [0, 1], amassa), od(3, 3.2, 2.6));
  assert.equal(w.av[0].regra, 'azarao'); assert.equal(w.av[0].sel, 'fora'); assert.equal(w.av[0].limite, 2.73);
  assert.match(w.msgs[0].msg, /CONTRA o Fora/); assert.match(w.msgs[0].msg, /até o apito final/); assert.match(w.msgs[0].msg, /em avaliação/);
  await w.passo(fx(70, [1, 1], amassa), od(2, 3, 5)); await w.passo(fx(88, [1, 1], amassa), od(3, 1.3, 9));
  assert.equal(w.av[0].status, 'aberto'); assert.equal(w.msgs.length, 1);
  await w.passo(fx(90, [1, 1], amassa, 'FT'), null);
  assert.ok(w.av[0].resultado > 0); assert.equal(w.av[0].como, 'fim de jogo');
});
test('azarão segura a vitória: red de 100%', async () => {
  const w = mundo(); w.pre = preJogo(1.5, 6);
  await w.passo(fx(40, [0, 1], amassa), od(3, 3.2, 2.6)); await w.passo(fx(90, [0, 1], amassa, 'FT'), null);
  assert.equal(w.av[0].resultado, -1); assert.match(w.msgs.at(-1).titulo, /^RED/);
});
test('azarão: teto do lay é 5 e não avisa acima de 4,60', async () => {
  const w = mundo(); w.pre = preJogo(1.3, 9); await w.passo(fx(40, [0, 1], amassa), od(2, 3.2, 4.6)); assert.equal(w.av[0].limite, 4.83);
  const v = mundo(); v.pre = w.pre; await v.passo(fx(40, [0, 1], amassa), od(2, 3.2, 4.7)); assert.equal(v.av.length, 0);
});
test('azarão: não avisa se quem lidera era o favorito, sem odd de antes, ou gol só no 2º tempo', async () => {
  for (const [pre, f] of [[preJogo(6, 1.5), fx(40, [0, 1], amassa)], [[], fx(40, [0, 1], amassa)], [preJogo(1.5, 6), fx(55, [0, 1], amassa, '2H', { home: 0, away: 0 })]]) {
    const w = mundo(); w.pre = pre; await w.passo(f, od(3, 3.2, 2.6)); assert.equal(w.av.length, 0);
  }
  const ok = mundo(); ok.pre = preJogo(1.5, 6); await ok.passo(fx(55, [0, 1], amassa, '2H', { home: 0, away: 1 }), od(3, 3.2, 2.6)); assert.equal(ok.av.length, 1);
});
test('odd de antes do jogo é consultada uma vez só', async () => {
  const w = mundo(); w.pre = []; for (const m of [40, 41]) await w.passo(fx(m, [0, 1], amassa), od(3, 3.2, 2.6));
  assert.equal(w.calls.filter(c => c.startsWith('/odds?')).length, 1);
});
test('a favor do favorito entre 1,40 e 1,50, levado até o final', async () => {
  const w = mundo(); w.pre = preJogo(1.4, 7);
  await w.passo(fx(20, [0, 0], [st(1, 1, 3), st(2, 0, 2)]), od(1.42, 4.5, 8)); assert.equal(w.av.length, 0);
  await w.passo(fx(30, [0, 0], [st(1, 4, 8), st(2, 0, 2)]), od(1.5, 4.5, 8));
  assert.equal(w.av[0].regra, 'favorito'); assert.equal(w.av[0].limite, 1.46); assert.match(w.msgs[0].msg, /acertar 70%/);
  await w.passo(fx(90, [2, 0], bons, 'FT'), null); assert.ok(w.av[0].resultado > .4);
});

test('depois do aviso contra o empate, ainda sai o contra o azarão, uma vez só', async () => {
  const w = mundo(); w.pre = [{ bookmakers: [{ bets: [{ id: 1, values: [{ value: 'Home', odd: '1.60' }, { value: 'Away', odd: '5.00' }] }] }] }];
  await w.passo(fx(30, [0, 0], bons), od(2, 3.4, 4)); assert.equal(w.av[0].regra, 'empate');
  const am = [st(1, 6, 14, '1.4'), st(2, 2, 5, '0.4')];
  const r = await w.passo(fx(41, [0, 1], am), od(2.6, 3.4, 3));
  assert.deepEqual(w.av.map(a => a.regra), ['empate', 'azarao']);
  assert.equal(w.av[0].status, 'saindo'); assert.ok(r.proximo - Date.now() < 5 * 60000); // ainda falta fechar o contra o empate
  await w.passo(fx(45, [0, 1], am), od(2.6, 3.4, 3)); assert.equal(w.av.length, 2);
});
test('regra com saída no meio não repete no mesmo jogo', async () => {
  const w = mundo();
  await w.passo(fx(30, [0, 0], bons), od(2, 3.4, 4)); await w.passo(fx(46, [0, 0], bons), od(2, 3.4, 4));
  assert.equal(w.av.length, 1);
});

test('minuto ou fim impossível vindo da API não fecha aviso', async () => {
  const w = mundo(), em = m => new Date(Date.now() - m * 60000).toISOString(), com = (f, m) => { f.fixture.date = em(m); return f; };
  await w.passo(com(fx(40, [0, 0], bons), 40), od(2, 3, 4)); assert.equal(w.av.length, 1);
  for (const f of [com(fx(90, [0, 0], bons, 'HT'), 45), com(fx(90, [0, 0], bons, '1H'), 45), com(fx(90, [0, 0], bons, '2H'), 45), com(fx(90, [0, 0], bons, 'FT'), 45)]) {
    await w.passo(f, od(2.5, 2.75, 3)); assert.equal(w.av[0].status, 'aberto'); assert.equal(w.msgs.length, 1);
  }
  await w.passo(com(fx(75, [0, 0], bons), 92), od(3, 1.9, 5)); assert.equal(w.av[0].status, 'fechado');
});
