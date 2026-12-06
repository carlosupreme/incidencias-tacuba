/// <reference lib="webworker" />
/*
 * Service worker de la bitácora:
 * 1. Guarda la app (HTML, JS, CSS, íconos) al instalarse, para que abra sin red.
 * 2. Guarda las fotos de los reportes que ya se vieron o se descargaron antes.
 * 3. En Android/Chrome, envía lo capturado sin conexión cuando vuelve la red,
 *    aunque la app esté cerrada (Background Sync).
 * 4. Muestra las notificaciones push.
 *
 * Los datos (tareas, incidencias) no pasan por aquí: los guarda TanStack Query en
 * IndexedDB (offline/persist.ts). La API nunca se sirve de un caché del service worker.
 */
import { CacheableResponsePlugin } from "workbox-cacheable-response";
import { clientsClaim } from "workbox-core";
import { ExpirationPlugin } from "workbox-expiration";
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { CacheFirst } from "workbox-strategies";
import { SYNC_TAG, flushOutbox } from "./offline/outbox.ts";

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: (string | { url: string; revision: string | null })[] };

/** Background Sync todavía no viene en los tipos de TypeScript. */
interface SyncEvent extends ExtendableEvent {
    readonly tag: string;
    readonly lastChance: boolean;
}

self.skipWaiting();
clientsClaim();

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// Cualquier ruta de la app (/tareas, /incidencias/12…) abre el index.html guardado.
if (import.meta.env.PROD) {
    registerRoute(new NavigationRoute(createHandlerBoundToURL("/index.html"), { denylist: [/^\/api\//, /^\/certificado/] }));
}

const PHOTOS_CACHE = "fotos";

// Fotos: no cambian nunca (el id es del mensaje). Los videos no: piden por rangos y no conviene guardarlos.
registerRoute(
    ({ url, request }) => url.pathname.startsWith("/api/media/") && (request.destination === "image" || request.headers.has("X-Precarga")),
    new CacheFirst({
        cacheName: PHOTOS_CACHE,
        plugins: [
            new CacheableResponsePlugin({ statuses: [200] }),
            new ExpirationPlugin({ maxEntries: 300, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true }),
        ],
    }),
);

self.addEventListener("message", (event) => {
    // Al cerrar sesión se borran las fotos: en un teléfono compartido no deben quedar a la vista.
    if (event.data === "borrar-datos") event.waitUntil(caches.delete(PHOTOS_CACHE));
});

// --- Envío de lo capturado sin conexión, con la app cerrada (sólo Android/Chrome) ---

async function syncInBackground() {
    const outcome = await flushOutbox();
    // Si sigue sin red, el navegador vuelve a intentar más tarde (con esperas crecientes).
    if (outcome.state === "offline" || outcome.state === "error") throw new Error("Sin conexión con el servidor");

    const applied = outcome.results.filter((result) => result.status === "applied").length;
    if (!applied) return;
    // Si la app está a la vista, ella misma lo avisa.
    const windows = await self.clients.matchAll({ type: "window" });
    if (windows.some((client) => client.visibilityState === "visible")) return;
    if (Notification.permission !== "granted") return;
    await self.registration.showNotification(applied === 1 ? "Se envió lo que capturaste sin conexión" : `Se enviaron ${applied} registros capturados sin conexión`, {
        body: "Ya están en la bitácora.",
        icon: "/icon-192.png",
        badge: "/badge.png",
        tag: SYNC_TAG,
        data: { link: "/tareas" },
    });
}

self.addEventListener("sync", (event) => {
    const sync = event as SyncEvent;
    if (sync.tag === SYNC_TAG) sync.waitUntil(syncInBackground());
});

// --- Notificaciones push ---

self.addEventListener("push", (event) => {
    let data: { title?: string; body?: string; link?: string } = {};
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
