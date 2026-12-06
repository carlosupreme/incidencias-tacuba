import { api } from "./api.ts";

/**
 * Notificaciones push del navegador. Sólo existen en un contexto seguro
 * (HTTPS): por http://<ip> el navegador ni siquiera expone el service worker.
 */
export type PushState = "unsupported" | "insecure" | "denied" | "off" | "on";

/** En desarrollo vite-plugin-pwa sirve el service worker como módulo, en otra ruta. */
export const registerServiceWorker = () => {
    if (!("serviceWorker" in navigator)) return;
    const dev = import.meta.env.DEV;
    navigator.serviceWorker.register(dev ? "/dev-sw.js?dev-sw" : "/sw.js", { type: dev ? "module" : "classic" }).catch(() => undefined);
};

export async function pushState(): Promise<PushState> {
    if (!window.isSecureContext) return "insecure";
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
    if (Notification.permission === "denied") return "denied";
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    return subscription ? "on" : "off";
}

function keyToBytes(base64url: string): Uint8Array<ArrayBuffer> {
    const base64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

export async function enablePush(): Promise<PushState> {
    if ((await Notification.requestPermission()) !== "granted") return "denied";
    const registration = await navigator.serviceWorker.ready;
    const { publicKey } = await api.get<{ publicKey: string }>("/notifications/push/key");
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(publicKey) });
    await api.post("/notifications/push/subscribe", subscription.toJSON());
    return "on";
}

export async function disablePush(): Promise<PushState> {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
        await api.post("/notifications/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => undefined);
        await subscription.unsubscribe();
    }
    return "off";
}
