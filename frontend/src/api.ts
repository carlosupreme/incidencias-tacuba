/** Cliente de la API. La sesión va en una cookie httpOnly: aquí no se guarda ningún token. */
import { reportReachable } from "./offline/network.ts";

export const OFFLINE_MESSAGE = "No hay conexión con el servidor. Revisa que estés en la red de la planta.";

export class ApiError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/** Área de trabajo: viaja en cada petición y el servidor valida que la tengas asignada. */
let currentArea: string | null = null;

export const setApiArea = (area: number | "all" | null) => {
    currentArea = area === null ? null : String(area);
};
export const apiArea = () => currentArea;

const areaHeaders = (): Record<string, string> => (currentArea ? { "X-Area-Id": currentArea } : {});

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
        response = await fetch(`/api${path}`, {
            method,
            credentials: "same-origin",
            headers: { ...areaHeaders(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
            body: body === undefined ? undefined : JSON.stringify(body),
            // Con Wi-Fi que no llega al servidor, fetch puede tardar minutos en rendirse. Las
            // escrituras no se cortan: algunas esperan a la IA y un corte a medias confunde.
            signal: method === "GET" ? AbortSignal.timeout(30_000) : undefined,
        });
    } catch {
        reportReachable(false);
        throw new ApiError(0, OFFLINE_MESSAGE);
    }
    reportReachable(true);
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        if (response.status === 401 && !path.startsWith("/auth/")) window.dispatchEvent(new Event("sesion-cerrada"));
        throw new ApiError(response.status, data?.error ?? "No se pudo completar la operación.");
    }
    return data as T;
}

export const api = {
    get: <T>(path: string) => request<T>("GET", path),
    post: <T = { ok: true }>(path: string, body?: unknown) => request<T>("POST", path, body),
    patch: <T = { ok: true }>(path: string, body?: unknown) => request<T>("PATCH", path, body),
    delete: <T = { ok: true }>(path: string) => request<T>("DELETE", path),
};

/** POST que responde por partes (eventos SSE con JSON), para ver la respuesta escribirse. */
export async function streamEvents<E>(path: string, body: unknown, onEvent: (event: E) => void, signal?: AbortSignal): Promise<void> {
    let response: Response;
    try {
        response = await fetch(`/api${path}`, {
            method: "POST",
            credentials: "same-origin",
            headers: { ...areaHeaders(), "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal,
        });
    } catch (error) {
        if ((error as Error).name === "AbortError") return;
        throw new ApiError(0, OFFLINE_MESSAGE);
    }
    if (!response.ok || !response.body) {
        const data = await response.json().catch(() => null);
        if (response.status === 401) window.dispatchEvent(new Event("sesion-cerrada"));
        throw new ApiError(response.status, data?.error ?? "No se pudo completar la operación.");
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            let end: number;
            while ((end = buffer.indexOf("\n\n")) >= 0) {
                const line = buffer.slice(0, end).trim();
                buffer = buffer.slice(end + 2);
                if (line.startsWith("data: ")) onEvent(JSON.parse(line.slice(6)) as E);
            }
        }
    } catch (error) {
        if ((error as Error).name !== "AbortError") throw new ApiError(0, "Se cortó la conexión con el servidor.");
    }
}

/** Sube un audio y devuelve su texto; nulo si se canceló. */
export async function transcribeAudio(audio: Blob, signal: AbortSignal): Promise<{ text: string } | null> {
    let response: Response;
    try {
        response = await fetch("/api/assistant/transcribe", {
            method: "POST",
            credentials: "same-origin",
            headers: { ...areaHeaders(), "Content-Type": audio.type },
            body: audio,
            signal,
        });
    } catch (error) {
        if ((error as Error).name === "AbortError") return null;
        throw new ApiError(0, OFFLINE_MESSAGE);
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        if (response.status === 401) window.dispatchEvent(new Event("sesion-cerrada"));
        throw new ApiError(response.status, data?.error ?? "No se pudo transcribir el audio.");
    }
    return data as { text: string };
}

export const mediaUrl = (messageId: number) => `/api/media/${messageId}`;

export function query(params: Record<string, string | number | undefined | null>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
    const text = search.toString();
    return text ? `?${text}` : "";
}
