import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { notifySuperAdmins } from "./notifications.ts";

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
    if (total > 0 && newest) {
        notifySuperAdmins({
            kind: "update-available",
            title: total === 1 ? "Hay un cambio nuevo para instalar" : `Hay ${total} cambios nuevos para instalar`,
            body: pending.slice(0, 3).map((commit) => `• ${commit.mensaje ?? commit.commit}`).join("\n") + (total > 3 ? `\n…y ${total - 3} más` : ""),
            link: "/config/sistema",
            // Una vez por cada versión nueva, no cada minuto.
            dedupeKey: `update-available:${newest}`,
        });
    }

    const update = state.actualizacion;
    const title = update?.estado ? RESULT_TITLE[update.estado] : undefined;
    // "Ya estaba al día" no amerita aviso.
    if (title && update.fin && !/ya estaba al día/i.test(update.detalle ?? "")) {
        notifySuperAdmins({
            kind: "update-done",
            title,
            body: String(update.detalle ?? ""),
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
