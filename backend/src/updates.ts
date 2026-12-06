import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { notifySuperAdmins } from "./notifications.ts";
import { noteTitles, readReleases } from "./routes/system.ts";

/**
 * Avisos de actualizaciones. El servidor sólo es de la red local, así que GitHub
 * no le puede avisar: es deploy/actualizar.sh quien pregunta (cada 15 minutos) y
 * deja lo que encontró en data/actualizacion/estado.json. Aquí se lee ese archivo
 * y se avisa a los súper admins, en la campana y por push (que llega aunque el
 * teléfono no esté en la red).
 */

const RESULT_TITLE: Record<string, string> = {
    listo: "La Bitácora se actualizó",
    revertido: "La actualización no arrancó y se regresó a la versión anterior",
    fallo: "La actualización no se aplicó",
};

interface Commit {
    commit?: string;
    mensaje?: string;
}

const bullets = (lines: string[], max = 4) => lines.slice(0, max).map((line) => `• ${line}`).join("\n") + (lines.length > max ? `\n…y ${lines.length - max} más` : "");

export function checkUpdateNews(): void {
    let state: any;
    try {
        state = JSON.parse(fs.readFileSync(path.join(config.dataDir, "actualizacion", "estado.json"), "utf8"));
    } catch {
        return; // sin actualizador instalado no hay nada que avisar
    }

    const pending: Commit[] = Array.isArray(state.pendientes) ? state.pendientes : [];
    const total = Number(state.pendientesTotal ?? pending.length) || 0;
    const newest = pending[0]?.commit;
    // Las versiones nuevas (etiquetas de GitHub) traen sus notas; si todavía no hay etiqueta, se avisa con los commits.
    const releases = readReleases(state);
    const fresh = releases.filter((release) => !release.installed);
    if (total > 0 && newest) {
        const latest = fresh[0];
        notifySuperAdmins({
            kind: "update-available",
            title: latest
                ? fresh.length === 1 ? `Versión ${latest.name} disponible` : `Versión ${latest.name} disponible (${fresh.length} versiones nuevas)`
                : total === 1 ? "Hay un cambio nuevo para instalar" : `Hay ${total} cambios nuevos para instalar`,
            body: latest
                ? bullets(fresh.flatMap((release) => noteTitles(release.notes)))
                : bullets(pending.map((commit) => commit.mensaje ?? commit.commit ?? ""), 3),
            link: "/config/sistema",
            // Una vez por cada versión nueva, no cada minuto.
            dedupeKey: `update-available:${latest?.name ?? newest}`,
        });
    }

    const update = state.actualizacion;
    let title = update?.estado ? RESULT_TITLE[update.estado] : undefined;
    // "Ya estaba al día" no amerita aviso.
    if (title && update.fin && !/ya estaba al día/i.test(update.detalle ?? "")) {
        const installed = state.version?.nombre as string | undefined;
        const notes = update.estado === "listo" && installed ? noteTitles(releases.find((release) => release.name === installed)?.notes ?? "") : [];
        if (update.estado === "listo" && installed) title = `La Bitácora se actualizó a la versión ${installed}`;
        notifySuperAdmins({
            kind: "update-done",
            title,
            body: [String(update.detalle ?? ""), notes.length ? `Novedades:\n${bullets(notes)}` : ""].filter(Boolean).join("\n"),
            link: "/config/sistema",
            dedupeKey: `update-result:${update.fin}`,
        });
    }
}

export function startUpdateWatch() {
    const run = () => {
        try {
            checkUpdateNews();
        } catch (error) {
            console.error("[actualizaciones]", error);
        }
    };
    setTimeout(run, 20_000).unref();
    setInterval(run, 60_000).unref();
}
