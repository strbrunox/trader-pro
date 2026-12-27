// Regras dos avisos ao vivo. Só leitura e conta: nada aqui aposta nem fala com casa de aposta.
export const COMISSAO = 0.0525;      // sobre o ganho
export const FOLGA_SAIDA = 0.03;     // a saída é contada 3% pior que a odd de referência
export const AMOSTRA_MIN = 30;       // menos que isso o aviso sai marcado como TESTE
export const MAX_ABERTOS = 2;
const ODD_VELHA_MS = 4 * 60000;
const AO_VIVO = ['1H', 'HT', '2H', 'ET', 'BT', 'P', 'INT', 'SUSP', 'LIVE'];
const ACABOU = ['FT', 'AET', 'PEN'];

export const REGRAS = {
  empate: { nome: 'Contra o empate', minDe: 20, minAte: 60, sai: 75, oddMax: 4.0, oddMaxCedo: 3.5, cedoAte: 40, alvoMin: 2 },
  pressao: { nome: 'A favor de quem pressiona', minDe: 55, minAte: 75, sai: 85, oddMin: 1.6, oddMax: 4.0, alvoMin: 3 },
};

const num = v => { if (v == null || v === '') return null; const n = parseFloat(String(v).replace('%', '')); return Number.isFinite(n) ? n : null; };
const r2 = x => Math.round(x * 100) / 100;
export const br = x => r2(x).toFixed(2).replace('.', ',');

export function lerJogo(f) {
  const st = f.fixture.status.short, ft = (f.score && f.score.fulltime) || {};
  const acabou = ACABOU.includes(st);
  const j = {
    id: f.fixture.id, casa: f.teams.home.name, fora: f.teams.away.name, liga: [f.league.country, f.league.name].filter(Boolean).join(' · '),
    min: f.fixture.status.elapsed, st, vivo: AO_VIVO.includes(st), acabou, anulado: ['PST', 'CANC', 'ABD', 'AWD', 'WO'].includes(st),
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

export function podeInteressar(j, o) {
  if (!j.vivo || !o || j.min == null || j.st === 'HT') return false;
  const E = REGRAS.empate, P = REGRAS.pressao, dif = Math.abs(j.gols[0] - j.gols[1]);
  return (j.min >= E.minDe && j.min <= E.minAte && j.gols[0] + j.gols[1] === 0 && o.empate <= E.oddMax)
    || (j.min >= P.minDe && j.min <= P.minAte && dif <= 1);
}

// fotoAntes: estatística do mesmo jogo de 8 a 18 minutos (de jogo) atrás
export function decidir(j, o, fotoAntes) {
  const s = j.stats, out = [];
  if (!s || !podeInteressar(j, o)) return out;
  const soma = p => p[0] + p[1], alvo = soma(s.alvo), chutes = soma(s.chutes), xg = s.xg.some(x => x != null) ? (s.xg[0] || 0) + (s.xg[1] || 0) : null;
  const E = REGRAS.empate;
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

export function motivoSaida(a, j) {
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
  if (a.lado === 'contra') return saiu === 'empate' ? -1 : liquido(1 / (e - 1));
  return saiu === a.sel ? liquido(e - 1) : -1;
}
const liquido = x => Math.round((x > 0 ? x * (1 - COMISSAO) : Math.max(-1, x)) * 10000) / 10000;

export const pct = x => (x > 0 ? '+' : x < 0 ? '-' : '') + Math.abs(x * 100).toFixed(1).replace('.', ',') + '%';
export function textoHistorico(h) {
  if (!h || !h.n) return 'TESTE: primeiro aviso desta regra, sem histórico.';
  return `${h.n < AMOSTRA_MIN ? 'TESTE' : 'Histórico'}: ${h.n} aviso${h.n > 1 ? 's' : ''} fechado${h.n > 1 ? 's' : ''}, ${h.g} green, ${h.r} red. Média por aviso: ${pct(h.soma / h.n)} do risco.`;
}
export function textoEntrada(j, a, h) {
  return {
    titulo: `${h && h.n >= AMOSTRA_MIN ? '' : 'TESTE · '}${j.jogo} · ${j.min}'`,
    msg: [`${a.lado === 'contra' ? 'CONTRA' : 'A FAVOR'} ${a.lado === 'contra' ? a.nomeSel : 'do ' + a.nomeSel} (resultado final), placar ${j.gols.join('x')}.`,
      a.lado === 'contra' ? `Só vale com odd até ${br(a.limite)} (referência ${br(a.odd)}).` : `Só vale com odd de ${br(a.limite)} pra cima (referência ${br(a.odd)}).`,
      `Motivo: ${a.motivo}.`,
      `Sair: no próximo gol, de qualquer time, ou aos ${REGRAS[a.regra].sai}'.`,
      textoHistorico(h), 'Se a odd já passou do limite, esse aviso não vale mais.'].join('\n'),
  };
}
