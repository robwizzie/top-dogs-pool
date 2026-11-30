/*
 * Rack Up service worker.
 *
 * Deliberately tiny: it exists so Rack Up can be installed to a home screen
 * and can show "you're on deck" notifications (iOS and Android only allow
 * those through a service worker). It has no fetch handler and caches
 * nothing, so it can never serve a stale build after a deploy.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/rack";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (w.url.includes(url) && "focus" in w) return w.focus();
      }
      return self.clients.openWindow(url);
    }),
  );
});
