// Makes the app installable. Nothing is cached: agent data must be live, and the built
// assets are already cached by the browser under their hashed names.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
