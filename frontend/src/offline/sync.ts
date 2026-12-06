import { useSyncExternalStore } from "react";
import { ApiError } from "../api.ts";
import { isReachable, reportReachable, subscribeNetwork } from "./network.ts";
import { SYNC_TAG, flushOutbox, listOps, newOpId, onOutboxMessage, putOp, removeOp, type FlushOutcome, type OutboxOp, type SyncResult } from "./outbox.ts";

/**
 * El "trabajo en segundo plano" de la sincronización, pensado para no costar
 * rendimiento:
 *
 * - No hay un ciclo que corra todo el tiempo. Se envía cuando algo lo amerita:
 *   al capturar, al volver la red, al regresar a la app y, en Android, cuando
 *   el sistema avisa que hay red aunque la app esté cerrada (Background Sync).
 * - Un solo envío a la vez, en lotes de hasta 25 registros en una petición.
 * - Si el servidor falla (no la red), se reintenta con esperas crecientes,
 *   sólo mientras quede algo en la cola y la app esté a la vista.
 * - IndexedDB es asíncrono: leer y escribir la cola no traba la pantalla.
 */

export interface SyncSnapshot {
    ops: OutboxOp[];
    online: boolean;
    syncing: boolean;
}

let snapshot: SyncSnapshot = { ops: [], online: isReachable(), syncing: false };
const subscribers = new Set<() => void>();

function update(patch: Partial<SyncSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const subscriber of subscribers) subscriber();
}

const subscribe = (subscriber: () => void) => {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
};

export const useSync = () => useSyncExternalStore(subscribe, () => snapshot);

async function refreshOps() {
    try {
        update({ ops: await listOps() });
    } catch {
        // Sin IndexedDB (navegación privada en algunos navegadores) no hay cola que mostrar.
    }
}

// --- Envío ---

let chain: Promise<unknown> = Promise.resolve();
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryStep = 0;
const RETRY_DELAYS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];

/** Envía lo pendiente; si ya hay un envío en curso, se forma detrás. */
export function syncNow(immediateId?: string): Promise<FlushOutcome> {
    const run = chain.then(() => runSync(immediateId));
    chain = run.catch(() => undefined);
    return run;
}

async function runSync(immediateId?: string): Promise<FlushOutcome> {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    update({ syncing: true });
    let outcome: FlushOutcome;
    try {
        outcome = await flushOutbox(immediateId);
    } catch {
        outcome = { state: "error", results: [], sent: [] };
    }
    update({ syncing: false });

    if (outcome.state === "offline") {
        reportReachable(false);
        void registerBackgroundSync();
    } else if (outcome.state !== "error") {
        reportReachable(true);
        retryStep = 0;
    }
    // La sesión venció: se pide entrar otra vez y lo pendiente se envía después.
    if (outcome.state === "auth") window.dispatchEvent(new Event("sesion-cerrada"));
    if (outcome.state === "error") scheduleRetry();
    await refreshOps();
    return outcome;
}

function scheduleRetry() {
    clearTimeout(retryTimer);
    const delay = RETRY_DELAYS[Math.min(retryStep++, RETRY_DELAYS.length - 1)]!;
    retryTimer = setTimeout(() => {
        retryTimer = undefined;
        if (document.visibilityState === "visible") void syncNow();
    }, delay);
}

/** Android/Chrome: el sistema despierta al service worker cuando vuelve la red, aunque la app esté cerrada. */
async function registerBackgroundSync() {
    try {
        const registration = await navigator.serviceWorker?.getRegistration();
        const sync = (registration as (ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } }) | undefined)?.sync;
        await sync?.register(SYNC_TAG);
    } catch {
        // iPhone y Firefox no lo tienen: se envía al abrir la app con red.
    }
}

/** Que el navegador no borre la cola cuando le falte espacio. */
let persistAsked = false;
function askPersistence() {
    if (persistAsked) return;
    persistAsked = true;
    void navigator.storage?.persisted?.().then((persisted) => (persisted ? undefined : navigator.storage.persist())).catch(() => undefined);
}

// --- Capturar ---

/** Ids que una pantalla está esperando: su resultado lo muestra ella, no el aviso general. */
const awaiting = new Set<string>();

export type SubmitResult = "sent" | "queued";

/**
 * Guarda primero en el teléfono y luego intenta enviar. Con red se comporta como
 * siempre (si no procede, lanza el error para mostrarlo en el formulario); sin
 * red, o si el servidor tarda, queda en la cola y se envía solo.
 */
export async function submitOp(input: Omit<OutboxOp, "id" | "recordedAt" | "error">): Promise<SubmitResult> {
    const op: OutboxOp = { ...input, id: newOpId(), recordedAt: new Date().toISOString() };
    try {
        await putOp(op);
    } catch {
        throw new ApiError(0, "No se pudo guardar en el teléfono. Revisa que el navegador no esté en modo privado.");
    }
    await refreshOps();
    if (!isReachable()) {
        void registerBackgroundSync();
        askPersistence();
        return "queued";
    }

    awaiting.add(op.id);
    try {
        // Con un Wi-Fi que no llega al servidor, no se hace esperar a la persona: a los 6 s queda en la cola.
        const outcome = await Promise.race([syncNow(op.id), new Promise<null>((resolve) => setTimeout(() => resolve(null), 6_000))]);
        const result = outcome?.results.find((item) => item.id === op.id);
        if (result?.status === "applied" || result?.status === "conflict") return "sent";
        if (result?.status === "invalid") throw new ApiError(400, result.message ?? "No se pudo completar la operación.");
        askPersistence();
        return "queued";
    } finally {
        awaiting.delete(op.id);
    }
}

export const discardOp = (id: string) => removeOp(id).then(refreshOps);

// --- Arranque ---

let started = false;

/**
 * Se llama una vez con la sesión abierta. `onResults` recibe lo que se envió
 * sin que una pantalla lo estuviera esperando (en segundo plano).
 */
export function startSync(onResults: (results: SyncResult[], ops: OutboxOp[]) => void) {
    if (started) return;
    started = true;
    const hasPending = () => snapshot.ops.some((op) => !op.error);

    subscribeNetwork(() => {
        update({ online: isReachable() });
        if (isReachable() && hasPending()) void syncNow();
    });
    onOutboxMessage((message) => {
        void refreshOps();
        if (message.type === "results") {
            const background = message.results.filter((result) => !awaiting.has(result.id));
            if (background.length) onResults(background, message.ops);
        }
    });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && isReachable() && hasPending()) void syncNow();
    });
    void refreshOps().then(() => {
        if (hasPending()) void syncNow();
    });
}
