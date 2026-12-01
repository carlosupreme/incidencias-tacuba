import { db } from "../../db/database.ts";
import { HttpError } from "../../errors.ts";
import type { AreaScope } from "../../scope.ts";
import { getAiProvider } from "../infra/index.ts";
import type { AudioClip } from "../ports.ts";

const AUDIO_TYPES = new Set([
    "audio/webm", "audio/ogg", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/mpeg", "audio/mp3",
    "audio/wav", "audio/wave", "audio/x-wav", "audio/flac", "audio/x-flac",
]);

/** `audio/webm;codecs=opus` → `audio/webm`, o nulo si no es un formato que se pueda transcribir. */
export function normalizeAudioType(header: string | undefined): string | null {
    const mime = header?.split(";")[0]?.trim().toLowerCase();
    return mime && AUDIO_TYPES.has(mime) ? mime : null;
}

const MAX_TERMS = 150;

/**
 * Lo que se dice en planta: "Uniko", "Majagua", "tomboleado". Sin esta lista un
 * modelo de voz escribe el nombre de un hotel como suena. Sólo incluye lo que
 * esta persona puede ver en su alcance.
 */
export function dictationVocabulary(scope: AreaScope): string[] {
    const names = (sql: string) => db.all<{ name: string }>(sql).map((row) => row.name);
    const terms = [
        ...names("SELECT name FROM clients WHERE active = 1 ORDER BY name"),
        ...names(`SELECT x.name FROM categories x WHERE ${scope.on("x")} AND x.active = 1`),
        ...names(`SELECT x.name FROM departments x WHERE ${scope.on("x")} AND x.active = 1`),
        ...names(`SELECT x.name FROM action_types x WHERE ${scope.on("x")} AND x.active = 1`),
        ...names(`SELECT DISTINCT u.name FROM users u JOIN user_areas ua ON ua.user_id = u.id WHERE ua.area_id IN (${scope.areaIds.join(",")}) AND u.active = 1`),
        ...scope.allowed.filter((area) => scope.areaIds.includes(area.id)).map((area) => area.name),
    ];
    // El proveedor rechaza toda la petición si una palabra clave trae estos caracteres.
    const clean = terms.map((term) => term.replace(/[<>\r\n]+/g, " ").replace(/\s+/g, " ").trim()).filter((term) => term.length >= 2 && term.length <= 60);
    return [...new Set(clean)].slice(0, MAX_TERMS);
}

export async function transcribeDictation(scope: AreaScope, clip: AudioClip, signal?: AbortSignal): Promise<string> {
    const speech = getAiProvider()?.speech;
    if (!speech) throw new HttpError(503, "El dictado no está disponible con el proveedor de IA configurado");
    try {
        return await speech.transcribe(clip, { language: "es", vocabulary: dictationVocabulary(scope) }, signal);
    } catch (error) {
        if (signal?.aborted) throw new HttpError(499, "Dictado cancelado");
        const status = (error as { status?: number }).status;
        console.error("[dictado]", (error as Error).message);
        if (status === 400) throw new HttpError(422, "No se pudo leer ese audio. Intenta grabarlo de nuevo.");
        throw new HttpError(502, "No se pudo transcribir el audio. Inténtalo de nuevo.");
    }
}
