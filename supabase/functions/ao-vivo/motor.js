// Uma rodada do motor. Recebe as dependências (api, banco, aviso) pra poder ser testado sem rede.
import { REGRAS, MAX_ABERTOS, lerJogo, lerOdds, podeInteressar, decidir, eraFavorito, lerPre, motivoSaida, resultado, resultadoFinal, textoEntrada, textoHistorico, pct, br } from './regras.js';

export async function rodada({ api, db, avisar, agora = Date.now(), gratis }) {
  const abertos = await db.abertos();
  const vivos = new Map((await api('/fixtures?live=all')).map(f => [f.fixture.id, f]));
  // jogo com aviso aberto que saiu da lista: busca direto pra saber se acabou
  const sumidos = abertos.filter(a => !vivos.has(a.fid)).map(a => a.fid);
  if (sumidos.length) for (const f of await api('/fixtures?ids=' + [...new Set(sumidos)].slice(0, 20).join('-'))) vivos.set(f.fixture.id, f);
  const jogos = new Map([...vivos].map(([id, f]) => [id, lerJogo(f)]));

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

  const temJogo = [...jogos.values()].some(j => podeInteressar(j));
  if (!temJogo && !fechar.length) return { jogos: vivos.size, analisados: 0, novos: 0 };
  const odds = new Map((await api('/odds/live')).map(o => [o.fixture.id, lerOdds(o, agora)]));

  for (const [a, j] of fechar) {
    const o = odds.get(a.fid), p = o && o[a.sel]; if (!p) continue;
    // logo depois do gol a odd ainda pode ser a de antes: espera ela se mexer
    if (a.saida === 'gol' && Math.abs(p / a.odd - 1) < 0.03) continue;
    await fecha(a, j, resultado(a, p), a.saida === 'gol' ? 'saída no gol' : 'saída por tempo', p);
  }

  const semDados = await db.semDados();
  const jaAvisado = await db.jaAvisados();
  const cands = [...jogos.values()].filter(j => podeInteressar(j, odds.get(j.id) || null) && !semDados.has(j.id)).sort((a, b) => b.min - a.min).slice(0, gratis ? 20 : 60);
  let novos = 0, comStats = 0, nAbertos = (await db.abertos()).length;
  for (let i = 0; i < cands.length; i += 20) {
    for (const f of await api('/fixtures?ids=' + cands.slice(i, i + 20).map(j => j.id).join('-'))) {
      const j = lerJogo(f), o = odds.get(j.id);
      const antes = j.stats ? await db.fotoAntes(j.id, j.min) : null;
      await db.foto(j.id, j.min, j.stats);
      if (!j.stats) continue; comStats++;
      // placar mudou entre as duas consultas: a odd lida é de antes do gol
      const velho = jogos.get(j.id); if (velho.gols[0] !== j.gols[0] || velho.gols[1] !== j.gols[1]) continue;
      for (const a of decidir(j, o, antes)) {
        if (jaAvisado.has(j.id) || nAbertos >= MAX_ABERTOS) continue;
        if (a.favorito) {
          let pre = await db.pre(j.id);
          if (pre === undefined) { pre = lerPre(await api(`/odds?fixture=${j.id}&bet=1`)); await db.guardaPre(j.id, pre); }
          if (!eraFavorito(a, pre)) continue;
        }
        const h = await db.historico(a.regra), t = textoEntrada(j, a, h);
        if (!(await db.novo({ fid: j.id, jogo: j.jogo, liga: j.liga, min: j.min, gols: j.gols, regra: a.regra, lado: a.lado, sel: a.sel, nome_sel: a.nomeSel, odd: a.odd, limite: a.limite, motivo: a.motivo, stats: j.stats }))) continue;
        jaAvisado.add(j.id); nAbertos++; novos++;
        await avisar({ ...t, tags: ['soccer'], prioridade: 4 });
      }
    }
  }
  return { jogos: vivos.size, analisados: comStats, novos };

  async function fecha(a, j, res, como, oddSaida) {
    await db.mudar(a.id, { status: 'fechado', resultado: res, como, odd_saida: oddSaida, placar_fim: j.gols });
    const h = await db.historico(a.regra);
    await avisar({ titulo: `${res > 0.0004 ? 'GREEN' : res < -0.0004 ? 'RED' : 'ZERO A ZERO'} ${pct(res)} do risco · ${j.jogo}`, msg: `Resultado do aviso (${como}${oddSaida ? ', odd ' + br(oddSaida) : ''}). O seu pode ser diferente.\n${textoHistorico(h)}`, tags: [res > 0 ? 'white_check_mark' : 'small_red_triangle_down'], prioridade: 3 });
  }
}
