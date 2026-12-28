// Só recebe os avisos ao vivo e abre a tela deles. Não guarda página em cache.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch (er) {}
  e.waitUntil(self.registration.showNotification(d.titulo || 'Avisos ao vivo', { body: d.msg || 'Abra o app pra ver.', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.tag, data: { url: 'avisos.html' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL('avisos.html', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => { const c = l.find(x => x.url.startsWith(url)); return c ? c.focus() : clients.openWindow(url); }));
});
