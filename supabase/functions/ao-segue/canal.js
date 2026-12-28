// Entrega do aviso no celular: notificação do próprio app (web push) e ntfy como reserva.
import webpush from 'npm:web-push@3.6.7';

export const novasChaves = () => webpush.generateVAPIDKeys();

// Devolve { push, ntfy, erro }: quantos celulares receberam e se o ntfy aceitou.
export async function entregar(m, { subs, vapid, topico, remover, buscar = fetch }) {
  const r = { push: 0, ntfy: false, erro: null };
  for (const s of subs) {
    try {
      const d = webpush.generateRequestDetails({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ titulo: m.titulo, msg: m.msg }),
        { vapidDetails: { subject: 'https://strbrunox.github.io/trader-pro/', publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 600, urgency: 'high' });
      const { 'Content-Length': _, ...headers } = d.headers;
      const x = await buscar(d.endpoint, { method: 'POST', headers, body: d.body, signal: AbortSignal.timeout(8000) });
      if (x.ok) r.push++; else { r.erro = 'app ' + x.status; if (x.status === 404 || x.status === 410) await remover(s.endpoint); }
    } catch (e) { r.erro = 'app: ' + String(e.message || e).slice(0, 80); }
  }
  // o ntfy grátis tem limite por endereço de rede: só entra quando a notificação do app não chegou
  if (!r.push) {
    const x = await buscar('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ topic: topico, title: m.titulo, message: m.msg, tags: m.tags, priority: m.prioridade || 3 }) }).catch(() => null);
    r.ntfy = !!(x && x.ok); if (!r.ntfy) r.erro = [r.erro, 'ntfy ' + (x ? x.status : 'sem resposta')].filter(Boolean).join(', ');
  }
  return r;
}
