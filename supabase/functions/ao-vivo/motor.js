// Uma rodada do motor. Recebe as dependências (api, banco, aviso) pra poder ser testado sem rede.
import { REGRAS, MAX_ABERTOS, lerJogo, lerOdds, podeInteressar, decidir, eraFavorito, lerPre, motivoSaida, resultado, resultadoFinal, textoEntrada, textoHistorico, pct, br } from './regras.js';

const MIN = 60000;
const ULTIMO_MIN = Math.max(...Object.values(REGRAS).map(r => r.minAte));
const semAcento = t => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Pedido por nome ("maritimo", "braga") -> jogo da lista do dia
export function acharJogo(lista, a, b) {
  const tem = (g, x, y) => semAcento(g.casa).includes(semAcento(x)) && semAcento(g.fora).includes(semAcento(y));
  const r = lista.filter(g => tem(g, a, b) || tem(g, b, a));
  return r.length === 1 ? r[0] : null;
}

// escolhidos: [{ fid, ini }] do dia. sobra(): consultas restantes. Devolve em proximo (ms) quando vale rodar de novo.
export async function rodada({ api, db, avisar, escolhidos, sobra = () => 9999, agora = Date.now(), gratis }) {
  const abertos = await db.abertos(), avisados = await db.jaAvisados();
  // aviso que vai até o final encerra o jogo. Depois de um com saída no meio, ainda cabe um dos que vão até o final
  const ateOFim = fid => avisados.some(x => x.fid === fid && REGRAS[x.regra].sai == null);
  const cabe = (fid, regra) => !avisados.some(x => x.fid === fid) || (REGRAS[regra].sai == null && !ateOFim(fid));
  const passo = (!gratis ? 1 : escolhidos.length <= 2 ? 4 : 5) * MIN;
  const quando = [], comAviso = new Set(abertos.map(a => a.fid)), buscar = new Set(comAviso);
  for (const g of escolhidos) {
    const abre = +new Date(g.ini) + 15 * MIN;
    if (agora < abre) quando.push(abre);
    // guarda as últimas consultas pra fechar os avisos abertos
    else if (!comAviso.has(g.fid) && sobra() > 8) buscar.add(g.fid);
  }
  const ids = [...buscar], jogos = new Map();
  // o plano grátis não aceita o parâmetro ids, só um jogo por consulta
  for (let i = 0; i < ids.length; i += gratis ? 1 : 20) {
    const lote = ids.slice(i, i + (gratis ? 1 : 20));
    for (const f of await api(gratis ? '/fixtures?id=' + lote[0] : '/fixtures?ids=' + lote.join('-'))) jogos.set(f.fixture.id, lerJogo(f, agora));
  }

  // avisa a saída antes de gastar tempo com odds
  const fechar = [];
  for (const a of abertos) {
    const j = jogos.get(a.fid); if (!j) continue;
    if (j.anulado) { await fecha(a, j, 0, 'jogo interrompido', null); continue; }
    if (a.status === 'saindo' && a.saida === 'gol' && j.vivo && !motivoSaida(a, j)) {
      await db.mudar(a.id, { status: 'aberto', saida: null });
      await avisar({ titulo: `Gol anulado · ${j.jogo}`, msg: `Placar voltou pra ${j.gols.join('x')}. Quem ainda não saiu segue com a mesma regra. Quem já saiu, tudo certo.`, tags: ['information_source'] });
      continue;
    }
    if (j.acabou) { await fecha(a, j, resultadoFinal(a, j.gols), a.status === 'saindo' ? 'sem odd na saída, contado pelo placar final' : 'fim de jogo', null); continue; }
    const m = motivoSaida(a, j);
    if (a.status === 'aberto' && m) {
      a.status = 'saindo'; a.saida = m; await db.mudar(a.id, { status: 'saindo', saida: m });
      await avisar({ titulo: `SAIR · ${j.jogo} · ${j.min}'`, msg: `${m === 'gol' ? `Saiu gol: ${j.gols.join('x')}.` : `Chegou aos ${REGRAS[a.regra].sai}' sem gol.`} Feche a posição do aviso (${a.lado === 'contra' ? 'contra' : 'a favor'}: ${a.nome_sel}), se você entrou.${m === 'gol' ? ' O mercado pode ficar suspenso por um ou dois minutos.' : ''}`, tags: ['door'], prioridade: 4 });
    }
    if (a.status === 'saindo') fechar.push([a, j]);
  }

  for (const j of jogos.values()) {
    if (j.acabou || j.anulado) { await db.fim(j.id); continue; }
    if (comAviso.has(j.id)) continue;
    // passou da última janela, ou já teve aviso até o final: não gasta mais consulta
    if (ateOFim(j.id) || (j.min != null && j.min > ULTIMO_MIN)) { await db.fim(j.id); jogos.delete(j.id); }
  }

  const alvo = [...jogos.values()].filter(j => !ateOFim(j.id) && podeInteressar(j));
  let novos = 0, comStats = 0;
  if (alvo.length || fechar.length) {
    const brutas = new Map((await api('/odds/live')).map(o => [o.fixture.id, o]));
    const odds = new Map([...brutas].map(([id, o]) => [id, lerOdds(o, agora)]));

    for (const [a, j] of fechar) {
      const o = odds.get(a.fid), p = o && o[a.sel]; if (!p) continue;
      // logo depois do gol a odd ainda pode ser a de antes: espera ela se mexer
      if (a.saida === 'gol' && Math.abs(p / a.odd - 1) < 0.03) continue;
      await fecha(a, j, resultado(a, p), a.saida === 'gol' ? 'saída no gol' : 'saída por tempo', p);
    }

    let nAbertos = (await db.abertos()).length;
    for (const j of alvo) {
      const antes = j.stats ? await db.fotoAntes(j.id, j.min) : null;
      await db.foto(j.id, j.min, j.stats);
      if (!j.stats) continue; comStats++;
      // placar das odds diferente do placar do jogo: saiu gol entre as duas consultas
      const t = brutas.get(j.id) && brutas.get(j.id).teams;
      if (t && t.home && t.home.goals != null && (t.home.goals !== j.gols[0] || t.away.goals !== j.gols[1])) continue;
      for (const a of decidir(j, odds.get(j.id), antes)) {
        if (!cabe(j.id, a.regra) || nAbertos >= MAX_ABERTOS) continue;
        if (a.favorito) {
          let pre = await db.pre(j.id);
          if (pre === undefined) { pre = lerPre(await api(`/odds?fixture=${j.id}&bet=1`)); await db.guardaPre(j.id, pre); }
          if (!eraFavorito(a, pre)) continue;
        }
        const h = await db.historico(a.regra), t = textoEntrada(j, a, h);
        if (!(await db.novo({ fid: j.id, jogo: j.jogo, liga: j.liga, min: j.min, gols: j.gols, regra: a.regra, lado: a.lado, sel: a.sel, nome_sel: a.nomeSel, odd: a.odd, limite: a.limite, motivo: a.motivo, stats: j.stats }))) continue;
        avisados.push({ fid: j.id, regra: a.regra }); nAbertos++; novos++;
        await avisar({ ...t, tags: ['soccer'], prioridade: 4 });
      }
    }
  }

  // aviso que vai até o final não precisa de leitura no meio: volta perto do apito
  const ficou = new Map((await db.abertos()).sort((x, y) => (REGRAS[x.regra].sai ?? 0) - (REGRAS[y.regra].sai ?? 0)).map(a => [a.fid, a]));
  for (const id of ids) {
    const j = jogos.get(id), a = ficou.get(id);
    if (!j ? !a : !a && (j.acabou || j.anulado)) continue;
    if (a && j && REGRAS[a.regra].sai == null && j.min != null) quando.push(agora + Math.max(5, 98 - j.min + (j.min <= 45 ? 15 : 0)) * MIN);
    else quando.push(agora + passo);
  }
  return { jogos: ids.length, analisados: comStats, novos, proximo: quando.length ? Math.min(...quando) : null };

  async function fecha(a, j, res, como, oddSaida) {
    await db.mudar(a.id, { status: 'fechado', resultado: res, como, odd_saida: oddSaida, placar_fim: j.gols });
    const h = await db.historico(a.regra);
    await avisar({ titulo: `${res > 0.0004 ? 'GREEN' : res < -0.0004 ? 'RED' : 'ZERO A ZERO'} ${pct(res)} do risco · ${j.jogo}`, msg: `Resultado do aviso (${como}${oddSaida ? ', odd ' + br(oddSaida) : ''}). O seu pode ser diferente.\n${textoHistorico(h)}`, tags: [res > 0 ? 'white_check_mark' : 'small_red_triangle_down'], prioridade: 3 });
  }
}
