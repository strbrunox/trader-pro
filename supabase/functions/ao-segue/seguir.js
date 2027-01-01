// Compara a leitura nova do jogo com a anterior e diz o que contar pro Bruno. Só informa, não dá entrada.
const ACABOU = ['FT', 'AET', 'PEN'];
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

export function comparar(antes, f, agora = Date.now()) {
  const casa = f.teams.home.name, fora = f.teams.away.name, jogo = `${casa} x ${fora}`, st = f.fixture.status.short;
  const real = (agora - Date.parse(f.fixture.date)) / 60000;
  // a API às vezes manda fim ou minuto impossível: confere com o relógio
  const fim = ACABOU.includes(st) && real >= 92;
  const min = Math.min(f.fixture.status.elapsed ?? 0, st === '1H' || st === 'HT' ? 45 : real >= 125 ? 999 : Math.max(45, Math.floor(real - 8)));
  const ft = f.score && f.score.fulltime;
  const gols = fim && ft && ft.home != null ? [ft.home, ft.away] : [f.goals.home ?? 0, f.goals.away ?? 0];
  const ev = f.events || [], id = [f.teams.home.id, f.teams.away.id];
  const vermelhos = id.map(t => ev.filter(e => e.team.id === t && e.type === 'Card' && /red|second yellow/i.test(e.detail)).length);
  const st2 = id.map(t => (f.statistics || []).find(s => s.team.id === t)), v = (s, t) => { const x = s && s.statistics.find(i => i.type.toLowerCase() === t); return x ? num(x.value) : 0; };
  const par = t => st2.map(s => v(s, t));
  const stats = st2.every(Boolean) ? { chutes: par('total shots'), alvo: par('shots on goal'), xg: par('expected_goals'), posse: par('ball possession') } : null;
  const novo = { jogo, st, min, gols, vermelhos, stats, fim }, msgs = [];
  if (!antes || !antes.gols) return { novo, msgs };

  const placar = `${casa} ${gols[0]} x ${gols[1]} ${fora}`, resumo = stats ? `Chutes ${stats.chutes.join(' a ')}, no alvo ${stats.alvo.join(' a ')}.` : '';
  const nota = antes.nota ? [antes.nota] : [], manda = (titulo, linhas) => msgs.push({ titulo, msg: [...linhas, ...nota].filter(Boolean).join('\n') || placar, tags: ['soccer'], prioridade: 4 });
  const d = [0, 1].map(i => gols[i] - antes.gols[i]);
  if (d.some(x => x < 0)) manda(`Gol anulado · ${placar}`, [`${min}' de jogo. ${resumo}`]);
  else if (d.some(x => x > 0)) manda(`GOL do ${d[0] > 0 && d[1] > 0 ? casa + ' e do ' + fora : d[0] > 0 ? casa : fora} · ${placar}`, [`${min}' de jogo. ${resumo}`]);
  for (const i of [0, 1]) if (vermelhos[i] > (antes.vermelhos || [0, 0])[i]) manda(`Expulsão no ${i ? fora : casa} · ${placar}`, [`${min}' de jogo. ${resumo}`]);
  if (antes.st === 'HT' && st === '2H') manda(`Começou o 2º tempo · ${placar}`, [resumo]);
  if (fim) manda(`FIM · ${placar}`, [resumo]);
  return { novo, msgs };
}
