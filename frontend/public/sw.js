/*
 * Service worker de la bitácora. Hace dos cosas: permite instalar la app y
 * muestra las notificaciones push. No guarda nada sin conexión a propósito:
 * la bitácora vive en el servidor de la planta y una copia vieja en el
 * teléfono sólo confundiría.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
    let data = {};
    try {
        data = event.data ? event.data.json() : {};
    } catch {
        data = { title: event.data ? event.data.text() : "" };
    }
    event.waitUntil(
        self.registration.showNotification(data.title || "Bitácora de incidencias", {
            body: data.body || "",
            icon: "/icon-192.png",
            badge: "/badge.png",
            data: { link: data.link || "/" },
            tag: data.link || undefined,
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const link = new URL(event.notification.data?.link || "/", self.location.origin).href;
    event.waitUntil(
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
            const open = windows.find((client) => "focus" in client);
            if (open) return open.navigate(link).then((client) => (client || open).focus());
            return self.clients.openWindow(link);
        }),
    );
});
