/* Price Plot's service worker: only shows notifications for shared-trade messages and opens the right page when
   one is tapped. It doesn't cache anything, so the app and trade pages always load fresh. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil((async () => {
    // always shown: phones (iPhone especially) turn notifications off for sites that receive pushes and show nothing
    const url = new URL(d.url || "/", self.location.origin);
    await self.registration.showNotification(d.title || "Price Plot", { body: d.body || "New message", tag: d.tag, renotify: true, icon: "/brand/icon-192.png", badge: "/brand/icon-192.png", data: { url: url.href } });
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil((async () => {
    const want = new URL(url), list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const same = list.find((c) => new URL(c.url).pathname === want.pathname);
    if (same) { await same.focus(); same.postMessage({ type: "pp-open", url }); return; }
    await self.clients.openWindow(url);
  })());
});
