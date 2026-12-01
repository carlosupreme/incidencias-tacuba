import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { createContext, useContext, useEffect } from "react";
import { api } from "./api.ts";
import { toastError } from "./components/ui.tsx";
import type { AppSettings, AreaRef, Catalogs, User } from "./types.ts";

export const UserContext = createContext<User | null>(null);

export function useUser(): User {
    const user = useContext(UserContext);
    if (!user) throw new Error("useUser fuera de sesión");
    return user;
}

export interface AreaState {
    /** Área en la que se trabaja; nulo en "Todas las áreas". */
    current: AreaRef | null;
    isAll: boolean;
    areas: AreaRef[];
    canViewAll: boolean;
    select: (area: number | "all") => void;
}

export const AreaContext = createContext<AreaState | null>(null);

export function useArea(): AreaState {
    const area = useContext(AreaContext);
    if (!area) throw new Error("useArea fuera de un área");
    return area;
}

export const useCatalogs = () => useQuery({ queryKey: ["catalogs"], queryFn: () => api.get<Catalogs>("/catalogs"), staleTime: 60_000 });

export const useSettings = (enabled = true) =>
    useQuery({ queryKey: ["catalogs", "settings"], queryFn: () => api.get<AppSettings>("/catalogs/settings"), staleTime: 60_000, enabled });

const TOPICS = ["reports", "incidents", "tasks", "requests", "notifications", "catalogs", "whatsapp", "areas"] as const;

/**
 * Canal en vivo con el servidor: cuando algo cambia (llegó un mensaje al grupo,
 * alguien atendió una tarea) se vuelven a pedir sólo los datos afectados.
 */
export function useLiveUpdates() {
    const client = useQueryClient();
    useEffect(() => {
        const source = new EventSource("/api/notifications/stream");
        const handlers = TOPICS.map((topic) => {
            const handler = (event: MessageEvent) => {
                client.invalidateQueries({ queryKey: [topic] });
                // Si cambian tus áreas, cambia a dónde puedes entrar.
                if (topic === "areas") client.invalidateQueries({ queryKey: ["me"] });
                if (topic === "whatsapp") window.dispatchEvent(new CustomEvent("whatsapp", { detail: JSON.parse(event.data || "{}") }));
            };
            source.addEventListener(topic, handler);
            return [topic, handler] as const;
        });
        // Al volver de un corte de red puede haberse perdido algún aviso: se refresca todo.
        let wasDown = false;
        source.onerror = () => { wasDown = true; };
        source.onopen = () => { if (wasDown) client.invalidateQueries(); wasDown = false; };
        return () => {
            handlers.forEach(([topic, handler]) => source.removeEventListener(topic, handler));
            source.close();
        };
    }, [client]);
}

/** Mutación que al terminar refresca lo indicado y, si falla, muestra el motivo. */
export function useAction<TInput, TResult = unknown>(fn: (input: TInput) => Promise<TResult>, invalidate: QueryKey[] = [], onDone?: (result: TResult, input: TInput) => void) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: fn,
        onSuccess: (result, input) => {
            for (const queryKey of invalidate) client.invalidateQueries({ queryKey });
            onDone?.(result, input);
        },
        onError: toastError,
    });
}
