import { onlineManager } from "@tanstack/react-query";

/**
 * ¿Llegamos al servidor de la planta? `navigator.onLine` no basta: el teléfono
 * puede estar "conectado" a datos móviles o a un Wi-Fi que no llega al servidor.
 *
 * Se decide con lo que ya pasa: cada petición de la app que responde dice "sí";
 * cada una que falla por red dice "no". Sólo mientras no hay conexión, y con la
 * pantalla visible, se pregunta a /api/health cada vez más espaciado (5 s → 1
 * min) para notar cuándo vuelve. Con red no hay ningún sondeo.
 */

let reachable = typeof navigator === "undefined" ? true : navigator.onLine;
const listeners = new Set<() => void>();
let probeTimer: ReturnType<typeof setTimeout> | undefined;
let probeStep = 0;
const PROBE_DELAYS = [5_000, 10_000, 20_000, 40_000, 60_000];

export const isReachable = () => reachable;

export function subscribeNetwork(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Lo llaman api.ts y la cola con el resultado real de cada petición. */
export function reportReachable(ok: boolean) {
    if (ok === reachable) return;
    reachable = ok;
    // TanStack Query pausa las consultas sin red (en vez de fallar y reintentar) y las retoma al volver.
    onlineManager.setOnline(ok);
    for (const listener of listeners) listener();
    if (ok) stopProbe();
    else scheduleProbe(true);
}

function stopProbe() {
    clearTimeout(probeTimer);
    probeTimer = undefined;
    probeStep = 0;
}

function scheduleProbe(reset = false) {
    if (reset) probeStep = 0;
    clearTimeout(probeTimer);
    probeTimer = setTimeout(probe, PROBE_DELAYS[Math.min(probeStep, PROBE_DELAYS.length - 1)]);
    probeStep++;
}

async function probe() {
    probeTimer = undefined;
    if (reachable) return;
    // En segundo plano no se gasta batería: se retoma al volver a la app.
    if (document.visibilityState !== "visible") return;
    try {
        const response = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(8_000) });
        if (response.ok) return reportReachable(true);
    } catch {
        // Sigue sin red.
    }
    scheduleProbe();
}

/** Pregunta ya (al volver a la app o cuando el sistema avisa que hay red). */
export function checkNow() {
    if (reachable) return;
    probeStep = 0;
    void probe();
}

let started = false;

export function startNetworkWatch() {
    if (started) return;
    started = true;
    // TanStack Query sigue nuestra decisión, no los eventos del navegador.
    onlineManager.setEventListener(() => () => undefined);
    onlineManager.setOnline(reachable);
    window.addEventListener("offline", () => reportReachable(false));
    window.addEventListener("online", checkNow);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") checkNow();
    });
    if (!reachable) scheduleProbe(true);
}
