import { config } from "../config.ts";
import { webhookUrl } from "../settings.ts";

/**
 * Cliente de Evolution API (self-hosted), una sola instancia: el número del sistema.
 *
 * Misma API que usa el proyecto dyc, con una diferencia de fondo: allá los
 * grupos se ignoran (`groupsIgnore: true`) y aquí son lo único que importa.
 */

export type WhatsAppState = "open" | "connecting" | "close" | "unknown" | "not_configured";

/** Evolution reemplaza la suscripción completa en cada llamada: la lista vive en un solo lugar. */
const WEBHOOK_EVENTS = ["QRCODE_UPDATED", "MESSAGES_UPSERT", "CONNECTION_UPDATE"];

export interface EvolutionGroup {
    id: string;
    subject: string;
    size?: number;
}

export interface MediaKey {
    id: string;
    remoteJid: string;
    fromMe: boolean;
    participant?: string;
}

class EvolutionError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

export function normalizeState(raw: unknown): Exclude<WhatsAppState, "not_configured"> {
    const value = String(raw ?? "").trim().toLowerCase();
    if (value === "open") return "open";
    if (value === "connecting") return "connecting";
    // Versiones anteriores de Evolution devolvían "closed".
    if (value === "close" || value === "closed") return "close";
    return "unknown";
}

export const evolutionConfigured = () => Boolean(config.evolution.url && config.evolution.apiKey);

async function request<T>(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    if (!evolutionConfigured()) throw new EvolutionError(503, "Evolution API no está configurada (EVOLUTION_API_URL / EVOLUTION_API_KEY)");
    const response = await fetch(`${config.evolution.url}${path}`, {
        method,
        headers: { "content-type": "application/json", accept: "application/json", apikey: config.evolution.apiKey },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) throw new EvolutionError(response.status, `Evolution ${method} ${path} → ${response.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
}

const instance = () => encodeURIComponent(config.evolution.instance);

const webhookSettings = () => ({
    enabled: true,
    url: webhookUrl(),
    byEvents: false,
    base64: true,
    events: WEBHOOK_EVENTS,
});

/** Estado de la sesión. No lanza: "no pudimos preguntar" es una respuesta, no un error. */
export async function getState(): Promise<WhatsAppState> {
    if (!evolutionConfigured()) return "not_configured";
    try {
        const data = await request<{ instance?: { state?: string } }>("GET", `/instance/connectionState/${instance()}`);
        return normalizeState(data.instance?.state);
    } catch (error) {
        // 404: la instancia todavía no existe en Evolution.
        if (error instanceof EvolutionError && error.status === 404) return "not_configured";
        console.warn("[whatsapp] no se pudo consultar el estado:", (error as Error).message);
        return "unknown";
    }
}

async function createInstance(): Promise<void> {
    await request("POST", "/instance/create", {
        instanceName: config.evolution.instance,
        qrcode: true,
        integration: "WHATSAPP-BAILEYS",
        groupsIgnore: false,
        rejectCall: false,
        alwaysOnline: false,
        readMessages: false,
        syncFullHistory: false,
        webhook: webhookSettings(),
    });
}

/**
 * Deja la instancia apuntando a este backend y escuchando grupos.
 *
 * Se repite en cada conexión porque el webhook queda fijo con la URL del día en
 * que se creó la instancia: si el servidor cambia de dirección, los mensajes
 * seguirían yendo a la anterior sin ningún error visible.
 */
export async function configureInstance(): Promise<void> {
    const settings = webhookSettings();
    try {
        await request("POST", `/webhook/set/${instance()}`, { webhook: settings });
    } catch (error) {
        // Evolution anteriores a 2.2 esperan el cuerpo plano y con otros nombres.
        if (!(error instanceof EvolutionError) || error.status !== 400) throw error;
        await request("POST", `/webhook/set/${instance()}`, {
            enabled: true,
            url: settings.url,
            webhookByEvents: false,
            webhookBase64: true,
            events: settings.events,
        });
    }
    await request("POST", `/settings/set/${instance()}`, {
        rejectCall: false,
        groupsIgnore: false,
        alwaysOnline: false,
        readMessages: false,
        readStatus: false,
        syncFullHistory: false,
    }).catch((error) => console.warn("[whatsapp] no se pudieron fijar los ajustes de la instancia:", (error as Error).message));
}

/** Crea la instancia si hace falta y devuelve el QR para enlazar el teléfono (nulo si ya está enlazado). */
export async function connect(): Promise<{ state: WhatsAppState; qr: string | null }> {
    let state = await getState();
    if (state === "not_configured") {
        if (!evolutionConfigured()) throw new EvolutionError(503, "Evolution API no está configurada");
        await createInstance();
        state = "connecting";
    } else {
        await configureInstance();
    }
    if (state === "open") return { state, qr: null };
    const data = await request<{ base64?: string }>("GET", `/instance/connect/${instance()}`);
    return { state: "connecting", qr: data.base64 ?? null };
}

/** Cierra la sesión sin borrar la instancia. Cerrar algo ya cerrado es un éxito. */
export async function logout(): Promise<void> {
    try {
        await request("DELETE", `/instance/logout/${instance()}`);
    } catch (error) {
        if (error instanceof EvolutionError && (error.status === 400 || error.status === 404)) return;
        throw error;
    }
}

export async function fetchGroups(): Promise<EvolutionGroup[]> {
    const data = await request<EvolutionGroup[]>("GET", `/group/fetchAllGroups/${instance()}?getParticipants=false`, undefined, 60_000);
    return Array.isArray(data) ? data.filter((group) => group?.id && group.id.endsWith("@g.us")) : [];
}

/** Descarga un archivo cuando el webhook llegó sin él (pasa con videos grandes). */
export async function downloadMedia(key: MediaKey): Promise<string | null> {
    try {
        const data = await request<{ base64?: string }>(
            "POST",
            `/chat/getBase64FromMediaMessage/${instance()}`,
            { message: { key }, convertToMp4: false },
            120_000,
        );
        return data.base64 ?? null;
    } catch (error) {
        console.warn("[whatsapp] no se pudo descargar el archivo:", (error as Error).message);
        return null;
    }
}
