// Do not cache authenticated pages, food records, API requests or Firebase traffic.
// Network is required for all records. This worker provides an installable shell.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate" || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sin conexión</title><body style="font:18px system-ui;padding:24px;color:#112B24"><h1>Vending 24H</h1><p>Sin conexión. Conéctate a Internet para consultar o registrar datos actualizados.</p><button onclick="location.reload()">Reintentar</button></body></html>',
    {headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control":"no-store"}}
  )));
});
