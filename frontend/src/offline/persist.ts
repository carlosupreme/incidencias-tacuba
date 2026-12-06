import type { Query, QueryClient } from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { createStore, del, get, set } from "idb-keyval";

/**
 * Copia en el teléfono de lo que el supervisor necesita para trabajar sin red:
 * su sesión, catálogos, sus tareas y el detalle de esas incidencias. Lo demás
 * (bandeja, indicadores, asistente) necesita al servidor y no se guarda.
 *
 * Se escribe en IndexedDB como objeto (sin JSON.stringify de todo el caché) y
 * a lo más una vez por segundo, más una última vez al salir de la app.
 */

/** Súbelo si cambia la forma de los datos guardados: lo anterior se descarta. */
const VERSION = "1";
export const OFFLINE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const KEY = "consultas";

const store = createStore("bitacora-consultas", "cache");

export function createPersister(throttleMs = 1_000): Persister {
    let pending: PersistedClient | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = () => {
        clearTimeout(timer);
        timer = undefined;
        if (pending) void set(KEY, pending, store).catch(() => undefined);
        pending = undefined;
    };
    window.addEventListener("pagehide", write);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") write();
    });
    return {
        persistClient(client) {
            pending = client;
            timer ??= setTimeout(write, throttleMs);
        },
        restoreClient: () => get<PersistedClient>(KEY, store).catch(() => undefined),
        removeClient: async () => {
            clearTimeout(timer);
            timer = undefined;
            pending = undefined;
            await del(KEY, store).catch(() => undefined);
        },
    };
}

export const persister = createPersister();

/** Qué consultas sirven sin red. */
const OFFLINE_KEYS = [["me"], ["catalogs"], ["tasks"], ["incidents", "detail"]];

export function shouldPersist(query: Query): boolean {
    if (query.state.status !== "success") return false;
    return OFFLINE_KEYS.some((prefix) => prefix.every((part, index) => query.queryKey[index] === part));
}

/** Lo guardado debe vivir en memoria al menos lo mismo que en disco, o se tira antes. */
export function keepOfflineQueries(client: QueryClient) {
    for (const queryKey of OFFLINE_KEYS) client.setQueryDefaults(queryKey, { gcTime: OFFLINE_MAX_AGE });
}

export const persistOptions = (persister: Persister) => ({
    persister,
    maxAge: OFFLINE_MAX_AGE,
    buster: VERSION,
    dehydrateOptions: { shouldDehydrateQuery: shouldPersist, shouldDehydrateMutation: () => false },
});
