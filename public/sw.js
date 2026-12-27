/* Price Plot's service worker: only shows notifications (shared-trade messages and price alerts) and opens the right
   page when one is tapped. It doesn't cache anything, so the app and trade pages always load fresh. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// the red number on the Home Screen icon: one more for each message that arrives; the app sets the real count when it's opened
async function badgeAdd() {
  try {
    const c = await caches.open("pp-badge"), r = await c.match("/n"), n = (r ? +(await r.text()) || 0 : 0) + 1;
    await c.put("/n", new Response(String(n)));
    if (self.navigator.setAppBadge) await self.navigator.setAppBadge(n);
  } catch {}
}
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil((async () => {
    // badge: Android's small status bar icon, which only uses the picture's shape, so it's a see-through one
    // always shown: phones (iPhone especially) turn notifications off for sites that receive pushes and show nothing
    const url = new URL(d.url || "/", self.location.origin);
    if (d.tag !== "pp-test") await badgeAdd();
    await self.registration.showNotification(d.title || "Price Plot", { body: d.body || "", tag: d.tag, renotify: true, icon: "/brand/icon-192.png", badge: "/brand/badge-96.png", data: { url: url.href } });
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
