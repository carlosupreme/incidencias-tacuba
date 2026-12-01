import type { DatabaseSync } from "node:sqlite";
import { db } from "./db/database.ts";
import { plain } from "./text.ts";
import { nowIso } from "./time.ts";

/**
 * Personas atendidas: a quién capacitó, retroalimentó o dio seguimiento la
 * supervisora. Cada área tiene su lista, que crece sola al registrar tareas,
 * para medir quién recibe seguimiento más seguido.
 */

/** Clave de comparación: "Geovanni", "geovanni " y "GEOVANNI" son la misma persona. */
export const subjectKey = (name: string) => plain(name).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();

const CONNECTORS = new Set(["de", "del", "el", "la", "las", "los", "y", "e"]);

/** Limpia espacios y, si vino todo en minúsculas o en mayúsculas, pone mayúscula inicial. */
export function cleanSubjectName(name: string): string {
    const text = name.replace(/\s+/g, " ").replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, "").trim();
    if (text !== text.toLowerCase() && text !== text.toUpperCase()) return text;
    return text
        .toLowerCase()
        .split(" ")
        .map((word, index) => (index > 0 && CONNECTORS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
        .join(" ");
}

// Palabras que delatan una frase y no un nombre ("se sigue reforzando…").
const SENTENCE = new Set(
    "se que no si le les lo sigue siguen esta estan hace hizo hacer para por con porque cuando pero mas muy tener dar dio da fue ya hay revisa reviso revisan analisis espera quien argumento entrego especialmente mejor".split(" "),
);
// Un artículo en medio ("Geovanni el acomodo") indica que la frase sigue; en un equipo es normal ("toda la plantilla").
const ARTICLES = new Set(["el", "la", "los", "las", "un", "una", "al"]);
const NOT_A_PERSON = new Set(["cliente", "clientes", "n a", "na", "ninguno", "nadie", "nada", "sra", "sr", "prueba", "lavado", "rezagos", "procedimiento", "incidencia"]);
// Así empiezan los equipos: pueden ser más largos y llevar artículos.
const GROUP = /^(personal|equipo|todo|toda|todos|area|ruta|turno|operador|operadores|operarios|recepcion|grupo|auxiliares)\b/;

/** "Personal de ruta", "Equipo de empaque": un equipo, no una persona. */
export const isGroupName = (name: string) => GROUP.test(subjectKey(name));

/**
 * Saca los nombres de lo que se escribía a mano antes ("Retroalimentación a
 * Edgar y Geovanni"). Si el texto es una frase, no adivina: se queda como nota.
 */
export function guessSubjectNames(text: string): string[] {
    const body = text
        .replace(/\([^)]*\)/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^(se\s+)?(le\s+)?(retro\S*|capacit\S*|di[oó]\s+seguimiento|seguimiento)(\s+(a la|a|al|con))?\s+/i, "")
        .replace(/^a\s+/i, "");
    if (!body || body.split(" ").length > 8) return [];
    const names = new Map<string, string>();
    for (const part of body.split(/\s*(?:[,;/.]|\s+y\s+|\s+e\s+)\s*/i)) {
        const name = cleanSubjectName(part.replace(/\s+[ye]$/i, ""));
        const key = subjectKey(name);
        const words = key.split(" ").filter(Boolean);
        const group = GROUP.test(key);
        if (!key || words.length > (group ? 5 : 3) || name.length > 40) continue;
        if (words.some((word) => SENTENCE.has(word) || (!group && ARTICLES.has(word)))) continue;
        if (NOT_A_PERSON.has(key) || words.includes("cliente")) continue;
        if (!names.has(key)) names.set(key, name);
    }
    return [...names.values()];
}

type Runner = Pick<DatabaseSync, "prepare">;

/** Busca o crea la persona; si se unió con otra, devuelve aquella. */
function resolveSubject(raw: Runner, areaId: number, name: string): number {
    const key = subjectKey(name);
    let row = raw.prepare("SELECT id, merged_into FROM action_subjects WHERE area_id = ? AND name_key = ?").get(areaId, key) as { id: number; merged_into: number | null } | undefined;
    if (!row) {
        const result = raw.prepare("INSERT INTO action_subjects (area_id, name, name_key, created_at) VALUES (?, ?, ?, ?)").run(areaId, name, key, nowIso());
        return Number(result.lastInsertRowid);
    }
    for (let hops = 0; row.merged_into && hops < 10; hops++) {
        row = raw.prepare("SELECT id, merged_into FROM action_subjects WHERE id = ?").get(row.merged_into) as { id: number; merged_into: number | null };
    }
    return row.id;
}

/** Guarda a quién se atendió en una tarea y deja el texto legible para el historial. */
export function setTaskSubjects(taskId: number, areaId: number, names: string[], raw: Runner = db.raw): string[] {
    const unique = new Map<string, string>();
    for (const name of names.map(cleanSubjectName)) if (subjectKey(name) && !unique.has(subjectKey(name))) unique.set(subjectKey(name), name);
    raw.prepare("DELETE FROM task_subjects WHERE task_id = ?").run(taskId);
    const ids = new Set<number>();
    for (const name of unique.values()) ids.add(resolveSubject(raw, areaId, name));
    const finalNames: string[] = [];
    for (const id of ids) {
        raw.prepare("INSERT OR IGNORE INTO task_subjects (task_id, subject_id) VALUES (?, ?)").run(taskId, id);
        finalNames.push((raw.prepare("SELECT name FROM action_subjects WHERE id = ?").get(id) as { name: string }).name);
    }
    return finalNames;
}

/** Para el historial del Excel y lo que ya estaba capturado: enlaza los nombres que se reconocen. */
export function linkSubjectsFromText(taskId: number, areaId: number, text: string, raw: Runner = db.raw) {
    const names = guessSubjectNames(text);
    if (names.length) setTaskSubjects(taskId, areaId, names, raw);
}

export function backfillSubjects(raw: DatabaseSync) {
    const rows = raw.prepare("SELECT id, area_id, subjects FROM tasks WHERE subjects != ''").all() as { id: number; area_id: number; subjects: string }[];
    for (const row of rows) linkSubjectsFromText(row.id, row.area_id, row.subjects, raw);
}
