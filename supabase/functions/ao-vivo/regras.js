// Regras dos avisos ao vivo. Só leitura e conta: nada aqui aposta nem fala com casa de aposta.
export const COMISSAO = 0.0525;      // sobre o ganho
export const FOLGA_SAIDA = 0.03;     // a saída é contada 3% pior que a odd de referência
export const AMOSTRA_MIN = 30;       // menos que isso o aviso sai marcado como EM AVALIAÇÃO
export const MAX_ABERTOS = 2;
const ODD_VELHA_MS = 4 * 60000;
const AO_VIVO = ['1H', 'HT', '2H', 'ET', 'BT', 'P', 'INT', 'SUSP', 'LIVE'];
const ACABOU = ['FT', 'AET', 'PEN'];

// sai: null = leva até o apito final (jeito do Bruno operar)
export const REGRAS = {
  azarao: { nome: 'Contra o azarão na frente', minDe: 20, minAte: 60, sai: null, oddMax: 4.6, tetoLay: 5.0, preMax: 1.9 },
  favorito: { nome: 'A favor do favorito', minDe: 15, minAte: 75, sai: null, oddMin: 1.4, oddMax: 1.5, preMax: 1.9, alvoMin: 3 },
  empate: { nome: 'Contra o empate', minDe: 20, minAte: 60, sai: 75, oddMax: 4.0, oddMaxCedo: 3.5, cedoAte: 40, alvoMin: 2 },
  pressao: { nome: 'A favor de quem pressiona', minDe: 55, minAte: 75, sai: 85, oddMin: 1.6, oddMax: 4.0, alvoMin: 3 },
};

const num = v => { if (v == null || v === '') return null; const n = parseFloat(String(v).replace('%', '')); return Number.isFinite(n) ? n : null; };
const r2 = x => Math.round(x * 100) / 100;
export const br = x => r2(x).toFixed(2).replace('.', ',');

export function lerJogo(f, agora = Date.now()) {
  const st = f.fixture.status.short, ft = (f.score && f.score.fulltime) || {};
  // a API às vezes manda minuto ou fim de jogo impossível: confere com o relógio desde o início
  const real = f.fixture.date ? (agora - Date.parse(f.fixture.date)) / 60000 : Infinity;
  const acabou = ACABOU.includes(st) && real >= 92;
  const teto = st === '1H' || st === 'HT' ? 45 : real >= 125 ? Infinity : Math.max(45, Math.floor(real - 8));
  const min = f.fixture.status.elapsed == null ? null : Math.min(f.fixture.status.elapsed, teto);
  if (f.fixture.status.elapsed > teto) console.warn('minuto estranho da API', f.fixture.id, st, f.fixture.status.elapsed, 'usei', teto);
  const j = {
    id: f.fixture.id, casa: f.teams.home.name, fora: f.teams.away.name, liga: [f.league.country, f.league.name].filter(Boolean).join(' · '),
    min, st, vivo: AO_VIVO.includes(st), acabou, intervalo: f.score && f.score.halftime && f.score.halftime.home != null ? [f.score.halftime.home, f.score.halftime.away] : null, anulado: ['PST', 'CANC', 'ABD', 'AWD', 'WO'].includes(st),
    // mercado de resultado vale pelos 90 minutos, sem prorrogação
    gols: acabou && ft.home != null ? [ft.home, ft.away] : [f.goals.home ?? 0, f.goals.away ?? 0], stats: null,
  };
  j.jogo = j.casa + ' x ' + j.fora;
  if (Array.isArray(f.statistics) && f.statistics.length === 2) {
    const lado = id => f.statistics.find(s => s.team.id === id) || { statistics: [] };
    const v = (s, t) => { const x = s.statistics.find(i => i.type.toLowerCase() === t); return x ? num(x.value) : null; };
    const h = lado(f.teams.home.id), a = lado(f.teams.away.id), par = t => [v(h, t), v(a, t)];
    const s = { alvo: par('shots on goal'), chutes: par('total shots'), xg: par('expected_goals'), cantos: par('corner kicks'), posse: par('ball possession') };
    // a API devolve null tanto pra "zero" quanto pra "sem cobertura": só vale se vier algum chute
    if (s.chutes.some(x => x != null) && s.alvo.some(x => x != null)) {
      for (const k of ['alvo', 'chutes', 'cantos']) s[k] = s[k].map(x => x ?? 0);
      j.stats = s;
    }
  }
  return j;
}

// Odds de resultado final (1X2). Mercado parado, bloqueado ou odd velha = sem preço.
export function lerOdds(o, agora = Date.now()) {
  if (!o || !o.status || o.status.stopped || o.status.blocked || o.status.finished) return null;
  if (!o.update || agora - Date.parse(o.update) > ODD_VELHA_MS) return null;
  const m = (o.odds || []).find(x => /^(fulltime result|full time result|match winner|1x2)$/i.test(String(x.name).trim()));
  if (!m) return null;
  const p = nome => { const v = m.values.find(x => String(x.value).toLowerCase() === nome); const n = v && !v.suspended ? num(v.odd) : null; return n > 1 ? n : null; };
  const r = { casa: p('home'), empate: p('draw'), fora: p('away') };
  return r.casa && r.empate && r.fora ? r : null;
}

// Odds de antes do jogo (/odds?fixture=&bet=1): mediana entre as casas, só pra saber quem é o favorito.
export function lerPre(r) {
  const c = { home: [], away: [] };
  for (const b of (r && r[0] && r[0].bookmakers) || []) for (const m of b.bets || []) if (m.id === 1) for (const v of m.values || []) { const k = String(v.value).toLowerCase(), n = num(v.odd); if (c[k] && n > 1) c[k].push(n); }
  const med = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  return c.home.length && c.away.length ? { casa: med(c.home), fora: med(c.away) } : null;
}

// Quem está na frente por um gol feito até o intervalo (0 casa, 1 fora), ou -1
function naFrente(j) {
  const d = j.gols[0] - j.gols[1]; if (Math.abs(d) !== 1) return -1;
  const i = d > 0 ? 0 : 1, h = j.st === '1H' || j.st === 'HT' ? j.gols : j.intervalo;
  return h && h[i] > h[1 - i] ? i : -1;
}
const dentro = (R, j) => j.min >= R.minDe && j.min <= R.minAte;

// Sem odds (o = undefined) responde só pelo minuto e placar, pra não gastar consulta à toa.
export function podeInteressar(j, o) {
  if (!j.vivo || j.min == null || o === null) return false;
  const { empate: E, pressao: P, azarao: A, favorito: F } = REGRAS, dif = Math.abs(j.gols[0] - j.gols[1]), i = naFrente(j);
  if (dentro(A, j) && i >= 0 && (!o || (i ? o.fora : o.casa) <= A.oddMax)) return true;
  if (j.st === 'HT') return false;
  return (dentro(E, j) && j.gols[0] + j.gols[1] === 0 && (!o || o.empate <= E.oddMax))
    || (dentro(P, j) && dif <= 1)
    || (dentro(F, j) && dif === 0 && (!o || Math.min(o.casa, o.fora) <= F.oddMax));
}

// fotoAntes: estatística do mesmo jogo de 8 a 18 minutos (de jogo) atrás
export function decidir(j, o, fotoAntes) {
  const s = j.stats, out = [];
  if (!s || !o || !podeInteressar(j, o)) return out;
  const soma = p => p[0] + p[1], alvo = soma(s.alvo), chutes = soma(s.chutes), xg = s.xg.some(x => x != null) ? (s.xg[0] || 0) + (s.xg[1] || 0) : null;
  const recente = i => fotoAntes && { meus: s.chutes[i] - fotoAntes.chutes[i], dele: s.chutes[1 - i] - fotoAntes.chutes[1 - i], min: j.min - fotoAntes.min };
  const nome = i => i ? j.fora : j.casa, lado = i => i ? 'fora' : 'casa';

  const A = REGRAS.azarao, z = naFrente(j);
  if (z >= 0 && dentro(A, j)) {
    const f = 1 - z, odd = o[lado(z)], r = recente(f);
    // favorito amassando no jogo todo e, se já houver leitura anterior, sem ter parado agora
    const amassa = s.alvo[f] >= 2 && s.alvo[f] > s.alvo[z] && s.chutes[f] >= 5 && s.chutes[f] >= 1.5 * s.chutes[z] && (!r || j.st === 'HT' || (r.meus >= 2 && r.meus > r.dele));
    if (amassa && odd <= A.oddMax)
      out.push({ regra: 'azarao', lado: 'contra', sel: lado(z), nomeSel: 'o ' + nome(z), odd, limite: r2(Math.min(A.tetoLay, odd * 1.05)), favorito: lado(f),
        motivo: `${nome(z)} saiu na frente, mas ${nome(f)} era favorito e tem ${s.chutes[f]} chutes a ${s.chutes[z]}, ${s.alvo[f]} a ${s.alvo[z]} no alvo` });
  }
  const F = REGRAS.favorito;
  if (dentro(F, j) && j.st !== 'HT' && j.gols[0] === j.gols[1]) for (const i of [0, 1]) {
    const odd = o[lado(i)], r = recente(i);
    if (r && odd >= F.oddMin && odd <= F.oddMax && s.alvo[i] >= F.alvoMin && s.alvo[i] >= 2 * s.alvo[1 - i] && r.meus >= 3 && r.dele <= 1)
      out.push({ regra: 'favorito', lado: 'favor', sel: lado(i), nomeSel: nome(i), odd, limite: r2(Math.max(F.oddMin, odd * 0.97)), favorito: lado(i),
        motivo: `${nome(i)} era favorito e tem ${r.meus} chutes a ${r.dele} nos últimos ${r.min} minutos, ${s.alvo[i]} a ${s.alvo[1 - i]} no alvo` });
  }

  const E = REGRAS.empate;
  if (j.st === 'HT') return out;
  if (soma(j.gols) === 0 && j.min >= E.minDe && j.min <= E.minAte) {
    const teto = j.min < E.cedoAte ? E.oddMaxCedo : E.oddMax;
    const aberto = alvo >= 4 || (xg != null && xg >= 1) || chutes >= 12;
    if (alvo >= E.alvoMin && aberto && o.empate <= teto)
      out.push({ regra: 'empate', lado: 'contra', sel: 'empate', nomeSel: 'o empate', odd: o.empate, limite: r2(Math.min(teto, o.empate * 1.05)),
        motivo: `0x0 com ${alvo} chutes no alvo e ${chutes} no total` + (xg != null ? `, xG ${br(xg)}` : '') });
  }
  const P = REGRAS.pressao;
  if (fotoAntes && j.min >= P.minDe && j.min <= P.minAte) for (const i of [0, 1]) {
    const k = 1 - i, odd = i ? o.fora : o.casa, dif = j.gols[i] - j.gols[k];
    const meus = s.chutes[i] - fotoAntes.chutes[i], dele = s.chutes[k] - fotoAntes.chutes[k];
    if ((dif === 0 || dif === -1) && s.alvo[i] >= P.alvoMin && s.alvo[i] >= 2 * s.alvo[k] && meus >= 3 && dele <= 1 && odd >= P.oddMin && odd <= P.oddMax)
      out.push({ regra: 'pressao', lado: 'favor', sel: i ? 'fora' : 'casa', nomeSel: i ? j.fora : j.casa, odd, limite: r2(Math.max(P.oddMin, odd * 0.95)),
        motivo: `${i ? j.fora : j.casa} com ${meus} chutes contra ${dele} nos últimos ${j.min - fotoAntes.min} minutos, ${s.alvo[i]} a ${s.alvo[k]} no alvo` });
  }
  return out;
}

// Confere com as odds de antes do jogo se o time apontado era mesmo o favorito
export function eraFavorito(a, pre) {
  return !!pre && pre[a.favorito] <= REGRAS[a.regra].preMax && pre[a.favorito] < pre[a.favorito === 'casa' ? 'fora' : 'casa'];
}

// Quanto precisa acertar pra ficar no zero, levando até o final e já pagando a comissão
export function acertoMinimo(a) {
  const ganho = (a.lado === 'contra' ? 1 / (a.limite - 1) : a.limite - 1) * (1 - COMISSAO);
  return 1 / (1 + ganho);
}

export function motivoSaida(a, j) {
  if (REGRAS[a.regra].sai == null) return null;
  if (j.gols[0] !== a.gols[0] || j.gols[1] !== a.gols[1]) return 'gol';
  if (j.min != null && j.min >= REGRAS[a.regra].sai) return 'tempo';
  return null;
}

// Resultado em fração do risco (1 = 100% do que estava em risco). Entrada contada na pior odd que o aviso aceitava.
export function resultado(a, oddRef) {
  const e = a.limite;
  if (a.lado === 'contra') { const s = oddRef * (1 - FOLGA_SAIDA); return liquido((1 - e / Math.max(1.01, s)) / (e - 1)); }
  return liquido(e / (oddRef * (1 + FOLGA_SAIDA)) - 1);
}
export function resultadoFinal(a, gols) {
  const saiu = gols[0] === gols[1] ? 'empate' : gols[0] > gols[1] ? 'casa' : 'fora', e = a.limite;
  if (a.lado === 'contra') return saiu === a.sel ? -1 : liquido(1 / (e - 1));
  return saiu === a.sel ? liquido(e - 1) : -1;
}
const liquido = x => Math.round((x > 0 ? x * (1 - COMISSAO) : Math.max(-1, x)) * 10000) / 10000;

export const pct = x => (x > 0 ? '+' : x < 0 ? '-' : '') + Math.abs(x * 100).toFixed(1).replace('.', ',') + '%';
export function textoHistorico(h) {
  if (!h || !h.n) return 'Regra em avaliação: é o primeiro aviso dela, sem histórico e sem lucro provado.';
  return `${h.n < AMOSTRA_MIN ? 'Regra em avaliação' : 'Histórico'}: ${h.n} aviso${h.n > 1 ? 's' : ''} fechado${h.n > 1 ? 's' : ''}, ${h.g} green, ${h.r} red. Média por aviso: ${pct(h.soma / h.n)} do risco.`;
}
export function textoEntrada(j, a, h) {
  return {
    titulo: `ENTRADA${h && h.n >= AMOSTRA_MIN ? '' : ' (em avaliação)'} · ${j.jogo} · ${j.min}'`,
    msg: [`${a.lado === 'contra' ? 'CONTRA' : 'A FAVOR'} ${a.lado === 'contra' ? a.nomeSel : 'do ' + a.nomeSel} (resultado final), placar ${j.gols.join('x')}.`,
      a.lado === 'contra' ? `Só vale com odd até ${br(a.limite)} (referência ${br(a.odd)}).` : `Só vale com odd de ${br(a.limite)} pra cima (referência ${br(a.odd)}).`,
      `Motivo: ${a.motivo}.`,
      REGRAS[a.regra].sai == null ? `Plano: levar até o apito final. Se der errado, perde tudo que arriscou. Precisa acertar ${Math.ceil(acertoMinimo(a) * 100)}% das vezes pra empatar.`
        : `Sair: no próximo gol, de qualquer time, ou aos ${REGRAS[a.regra].sai}'.`,
      textoHistorico(h), 'Se a odd já passou do limite, esse aviso não vale mais.'].join('\n'),
  };
}
