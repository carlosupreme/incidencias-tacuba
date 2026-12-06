import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api, mediaUrl, query } from "../api.ts";
import type { IncidentDetail, Subject, Task } from "../types.ts";
import { isReachable } from "./network.ts";
import { useSync } from "./sync.ts";

/**
 * Mientras hay red, el teléfono del supervisor descarga lo que va a necesitar
 * sin ella: sus tareas, el detalle de esas incidencias y sus fotos.
 *
 * Para no estorbar: una cosa a la vez, cuando el navegador está desocupado
 * (requestIdleCallback), sólo lo que no se tiene o tiene más de 30 minutos, y
 * sin fotos si el teléfono está en ahorro de datos.
 */

const REFRESH_AFTER = 30 * 60_000;
const MAX_INCIDENTS = 40;
const PHOTOS_PER_INCIDENT = 6;
const photosDone = new Set<number>();

const idle = () =>
    new Promise<void>((resolve) => {
        if ("requestIdleCallback" in window) requestIdleCallback(() => resolve(), { timeout: 3_000 });
        else setTimeout(resolve, 300);
    });

const tasksKey = (status: string) => ["tasks", "list", status, ""];
const fetchTasks = (status: string) => () => api.get<Task[]>(`/tasks${query({ status, assigneeId: "" })}`);

export function useOfflinePrefetch(enabled: boolean) {
    const client = useQueryClient();
    const { online } = useSync();
    // La misma consulta que la pantalla "Mis tareas", así se comparte.
    const { data: tasks } = useQuery({ queryKey: tasksKey("pendiente"), queryFn: fetchTasks("pendiente"), enabled });

    useEffect(() => {
        if (!enabled || !online || !tasks) return;
        let cancelled = false;
        const stale = (queryKey: unknown[]) => {
            const state = client.getQueryState(queryKey);
            return !state?.dataUpdatedAt || Date.now() - state.dataUpdatedAt > REFRESH_AFTER;
        };
        const keepGoing = () => !cancelled && isReachable();

        void (async () => {
            for (const status of ["atrasada", "en_revision"]) {
                await idle();
                if (!keepGoing()) return;
                if (stale(tasksKey(status))) await client.prefetchQuery({ queryKey: tasksKey(status), queryFn: fetchTasks(status) });
            }
            const subjectsKey = ["catalogs", "subjects", false];
            if (keepGoing() && stale(subjectsKey)) await client.prefetchQuery({ queryKey: subjectsKey, queryFn: () => api.get<Subject[]>("/subjects") });

            const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
            const photos = Boolean(navigator.serviceWorker?.controller) && !saveData;
            const incidentIds = [...new Set(tasks.map((task) => task.incidentId))].slice(0, MAX_INCIDENTS);
            for (const id of incidentIds) {
                await idle();
                if (!keepGoing()) return;
                // La misma llave que la pantalla de detalle (el id como número).
                const key = ["incidents", "detail", id];
                if (stale(key)) await client.prefetchQuery({ queryKey: key, queryFn: () => api.get<IncidentDetail>(`/incidents/${id}`) });
                const detail = client.getQueryData<IncidentDetail>(key);
                if (!photos || !detail || photosDone.has(id)) continue;
                photosDone.add(id);
                const images = detail.reports.flatMap((report) => report.messages).filter((message) => message.kind === "image" && message.hasMedia);
                // El service worker las guarda; si ya las tenía, ni siquiera salen a la red.
                for (const image of images.slice(0, PHOTOS_PER_INCIDENT)) {
                    if (!keepGoing()) return;
                    await fetch(mediaUrl(image.id), { headers: { "X-Precarga": "1" }, credentials: "same-origin" }).catch(() => undefined);
                }
            }
        })();
        return () => { cancelled = true; };
    }, [enabled, online, tasks, client]);
}
