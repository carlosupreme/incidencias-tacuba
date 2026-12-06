/**
 * Cola de lo que el supervisor captura (seguimientos, apelaciones y
 * correcciones). Vive en IndexedDB, no en localStorage: es asíncrono (no traba
 * la pantalla al escribir), guarda objetos y, sobre todo, el service worker
 * también puede leerla para enviarla con la app cerrada (Android).
 *
 * Este archivo lo usan la página y el service worker: sólo APIs que existen en
 * los dos (fetch, IndexedDB, BroadcastChannel, Web Locks).
 */
import { createStore, del, set, values } from "idb-keyval";

export type OpKind = "complete" | "appeal" | "correct";

export interface OutboxOp {
    /** Lo genera el teléfono; el servidor lo usa para no aplicar dos veces lo mismo. */
    id: string;
    userId: number;
    areaId: number;
    kind: OpKind;
    taskId: number;
    incidentId: number;
    /** Folio, para mostrarlo mientras no se envía. */
    label: string;
    payload: unknown;
    /** Cuándo se capturó, en el reloj del teléfono. */
    recordedAt: string;
    /** El servidor no lo aceptó y hace falta que la persona lo revise. */
    error?: string;
}

export type SyncStatus = "applied" | "conflict" | "invalid" | "other-user" | "retry";
export interface SyncResult { id: string; status: SyncStatus; message?: string }

export type FlushState = "idle" | "done" | "offline" | "auth" | "error";
export interface FlushOutcome { state: FlushState; results: SyncResult[]; sent: OutboxOp[] }

/** Lo que se avisan entre pestañas y el service worker. */
export type OutboxMessage = { type: "changed" } | { type: "results"; results: SyncResult[]; ops: OutboxOp[] };

export const SYNC_TAG = "bitacora-cola";
const BATCH = 25;

let store: ReturnType<typeof createStore> | null = null;
const db = () => (store ??= createStore("bitacora-cola", "registros"));

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("bitacora-cola");
const listeners = new Set<(message: OutboxMessage) => void>();

/** Avisa a esta pestaña y a las demás (BroadcastChannel no se entrega a quien lo manda). */
export function announce(message: OutboxMessage) {
    channel?.postMessage(message);
    for (const listener of listeners) listener(message);
}

export function onOutboxMessage(listener: (message: OutboxMessage) => void): () => void {
    listeners.add(listener);
    const fromOthers = (event: MessageEvent<OutboxMessage>) => listener(event.data);
    channel?.addEventListener("message", fromOthers);
    return () => {
        listeners.delete(listener);
        channel?.removeEventListener("message", fromOthers);
    };
}

export async function listOps(): Promise<OutboxOp[]> {
    const ops = await values<OutboxOp>(db());
    return ops.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
}

export async function putOp(op: OutboxOp) {
    await set(op.id, op, db());
    announce({ type: "changed" });
}

export async function removeOp(id: string) {
    await del(id, db());
    announce({ type: "changed" });
}

/** Un id único sin depender de crypto.randomUUID, que no existe por http://IP. */
export function newOpId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Envía lo pendiente en lotes. Un solo envío a la vez en todo el navegador
 * (pestañas y service worker), con Web Locks; si dos coinciden, el segundo
 * espera y encuentra la cola ya vacía. `immediateId` es lo que la persona está
 * enviando en ese momento, con red: si no procede, se le contesta el error.
 */
export function flushOutbox(immediateId?: string): Promise<FlushOutcome> {
    const run = () => flush(immediateId);
    return typeof navigator !== "undefined" && navigator.locks ? navigator.locks.request("bitacora-cola", run) : run();
}

async function flush(immediateId?: string): Promise<FlushOutcome> {
    const results: SyncResult[] = [];
    const sent: OutboxOp[] = [];
    // Lo de otra cuenta o lo que el servidor pidió reintentar no se vuelve a mandar en esta vuelta.
    const skip = new Set<string>();
    const outcome = (state: FlushState): FlushOutcome => ({ state, results, sent });

    for (;;) {
        const ops = (await listOps()).filter((op) => !op.error && !skip.has(op.id));
        if (ops.length === 0) return outcome(results.length ? "done" : "idle");
        const batch = ops.slice(0, BATCH);

        let response: Response;
        try {
            response = await fetch("/api/sync", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ops: batch.map((op) => ({
                        id: op.id, userId: op.userId, areaId: op.areaId, kind: op.kind, taskId: op.taskId, incidentId: op.incidentId,
                        recordedAt: op.recordedAt, offline: op.id !== immediateId, payload: op.payload,
                    })),
                }),
                // Con Wi-Fi pero sin llegar al servidor, fetch puede tardar mucho en rendirse.
                signal: AbortSignal.timeout(20_000),
            });
        } catch {
            return outcome("offline");
        }
        if (response.status === 401) return outcome("auth");
        if (!response.ok) return outcome("error");
        const body = (await response.json().catch(() => null)) as { results?: SyncResult[] } | null;
        if (!body?.results) return outcome("error");

        for (const op of batch) {
            const result = body.results.find((item) => item.id === op.id);
            if (!result) skip.add(op.id);
            else if (result.status === "applied" || result.status === "conflict" || (result.status === "invalid" && op.id === immediateId)) {
                await del(op.id, db());
                sent.push(op);
            } else if (result.status === "invalid") {
                await set(op.id, { ...op, error: result.message ?? "El servidor no lo aceptó" }, db());
            } else {
                skip.add(op.id);
            }
        }
        results.push(...body.results);
        announce({ type: "results", results: body.results, ops: batch });
    }
}
