import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { requireSuperAdmin } from "../auth.ts";
import { config } from "../config.ts";
import { HttpError } from "../errors.ts";

/**
 * Actualizar la app desde GitHub. La app nunca toca git ni Docker: deja una
 * solicitud en data/actualizacion/ y deploy/actualizar.sh, que corre en el
 * servidor cada minuto, la atiende y escribe ahí cómo va.
 */
export const systemRouter = Router();
systemRouter.use(requireSuperAdmin);

/** La versión instalada y sus notas: la ve cualquier usuario (Novedades, Mi cuenta). */
export const releaseRouter = Router();

const folder = () => path.join(config.dataDir, "actualizacion");
// El actualizador deja su latido cada minuto; tres sin noticias es que no está.
const ALIVE_MS = 3 * 60_000;
// Si el actualizador se cortó a media actualización, el estado "en curso" no bloquea para siempre.
const STALE_MS = 30 * 60_000;

function readJson(file: string): any {
    try {
        return JSON.parse(fs.readFileSync(path.join(folder(), file), "utf8"));
    } catch {
        return null;
    }
}

export interface Release {
    name: string;
    date: string;
    notes: string;
    installed: boolean;
}

/** Versiones (etiquetas vX.Y.Z de GitHub) que anotó el actualizador, la más reciente primero. */
export function readReleases(state: any): Release[] {
    if (!Array.isArray(state?.versiones)) return [];
    return state.versiones
        .filter((v: any) => typeof v?.nombre === "string")
        .map((v: any) => ({ name: v.nombre, date: String(v.fecha ?? ""), notes: String(v.notas ?? ""), installed: Boolean(v.instalada) }));
}

/** Los títulos de las notas ("- **Título**"), para avisos cortos. */
export const noteTitles = (notes: string) =>
    notes.split("\n").map((line) => /^- \*\*(.+)\*\*\s*$/.exec(line)?.[1]).filter((title): title is string => Boolean(title));

export function readUpdateState(): any {
    return readJson("estado.json");
}

function snapshot() {
    const state = readJson("estado.json");
    const request = readJson("solicitud.json");
    const beat = Date.parse(state?.latido ?? "");
    const started = Date.parse(state?.actualizacion?.inicio ?? "");
    return {
        connected: Number.isFinite(beat) && Date.now() - beat < ALIVE_MS,
        running: state?.actualizacion?.estado === "en_curso" && Number.isFinite(started) && Date.now() - started < STALE_MS,
        request: request && ["aplicar", "revisar"].includes(request.accion) ? { action: request.accion as string, by: String(request.por ?? ""), at: String(request.en ?? "") } : null,
        repo: state?.repo ?? null,
        branch: state?.rama ?? null,
        version: state?.version ?? null,
        checkedAt: state?.revisado ?? null,
        checkError: state?.revisionError ?? null,
        pending: Array.isArray(state?.pendientes) ? state.pendientes : [],
        pendingTotal: Number(state?.pendientesTotal ?? 0),
        update: state?.actualizacion ?? null,
        releases: readReleases(state),
    };
}

function ask(action: "aplicar" | "revisar", by: string) {
    const current = snapshot();
    if (!current.connected) {
        throw new HttpError(409, "El actualizador del servidor no está instalado o no responde. En el servidor: ./deploy/actualizar.sh --instalar");
    }
    if (current.running) throw new HttpError(409, "Ya hay una actualización en curso");
    if (current.request?.action === "aplicar") throw new HttpError(409, "Ya se pidió una actualización; empieza en menos de un minuto");
    if (action === "revisar" && current.request) return;
    fs.mkdirSync(folder(), { recursive: true });
    const file = path.join(folder(), "solicitud.json");
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ accion: action, por: by, en: new Date().toISOString() }));
    fs.renameSync(`${file}.tmp`, file);
}

releaseRouter.get("/", (_req, res) => {
    const state = readJson("estado.json");
    const version = state?.version;
    if (!version?.nombre) return void res.json(null);
    const release = readReleases(state).find((item) => item.name === version.nombre);
    res.json({ name: version.nombre, extra: Number(version.adicionales ?? 0), commit: version.commit ?? null, date: release?.date ?? null, notes: release?.notes ?? "" });
});

systemRouter.get("/", (_req, res) => {
    res.json(snapshot());
});

systemRouter.post("/update", (req, res) => {
    ask("aplicar", req.user!.name);
    res.status(202).json(snapshot());
});

systemRouter.post("/check", (req, res) => {
    ask("revisar", req.user!.name);
    res.status(202).json(snapshot());
});
