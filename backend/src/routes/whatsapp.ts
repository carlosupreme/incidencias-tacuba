import { Router } from "express";
import { z } from "zod";
import { requireSuperAdmin } from "../auth.ts";
import { config } from "../config.ts";
import { db } from "../db/database.ts";
import { clearDraft, scheduleDraft } from "../ai/drafts.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import { notifySuperAdmins } from "../notifications.ts";
import { webhookToken } from "../settings.ts";
import { emitToAdmins, emitToAll, emitToSuperAdmins } from "../sse.ts";
import { plain } from "../text.ts";
import { nowIso } from "../time.ts";
import { idParam } from "./helpers.ts";
import { connect, evolutionConfigured, fetchGroups, getState, logout } from "../whatsapp/evolution.ts";
import { announceReport, applyEdit, ingestMessage } from "../whatsapp/ingest.ts";
import { parseEvolutionEvent } from "../whatsapp/parse.ts";

export const whatsappRouter = Router();
whatsappRouter.use(requireSuperAdmin);

const evolutionFailure = (error: unknown) =>
    new HttpError(502, `No se pudo hablar con Evolution API: ${(error as Error).message}`);

/** En modo demostración no hay Evolution detrás: las acciones reales se rechazan con una explicación. */
whatsappRouter.use((req, _res, next) => {
    if (config.demo && req.method === "POST") throw new HttpError(409, "En modo demostración WhatsApp está simulado. Usa “Simular reporte” en la bandeja.");
    next();
});

whatsappRouter.get("/status", async (_req, res) => {
    const last = db.get<{ at: string | null }>("SELECT MAX(sent_at) AS at FROM messages")!;
    res.json({
        demo: config.demo,
        configured: config.demo || evolutionConfigured(),
        state: config.demo ? "open" : await getState(),
        instance: config.evolution.instance,
        monitoredChats: db.get<{ total: number }>("SELECT COUNT(*) AS total FROM chats WHERE monitored = 1")!.total,
        lastMessageAt: last.at,
    });
});

/** Crea la instancia si no existe, la deja escuchando grupos y devuelve el QR. */
whatsappRouter.post("/connect", async (_req, res) => {
    try {
        res.json(await connect());
    } catch (error) {
        throw evolutionFailure(error);
    }
});

whatsappRouter.post("/logout", async (_req, res) => {
    try {
        await logout();
        res.json({ ok: true });
    } catch (error) {
        throw evolutionFailure(error);
    }
});

/** Compara sin "LavIns": el Excel dice "Condiciones defectuosas" y el grupo "Condiciones Defectuosas LavIns". */
const chatKey = (name: string) => plain(name).replace(/\blavins\b|\blavanderia\b/g, "").replace(/[^a-z0-9ñ]+/g, " ").trim();

/**
 * Trae los grupos donde está el número del sistema. Los nuevos entran SIN
 * monitorear: el admin elige cuáles alimentan la bitácora.
 */
whatsappRouter.post("/groups/sync", async (_req, res) => {
    let groups;
    try {
        groups = await fetchGroups();
    } catch (error) {
        throw evolutionFailure(error);
    }
    const summary = db.tx(() => {
        let added = 0;
        let linked = 0;
        for (const group of groups) {
            const name = String(group.subject ?? "").trim() || group.id;
            const existing = db.get<{ id: number }>("SELECT id FROM chats WHERE jid = ?", group.id);
            if (existing) {
                db.run("UPDATE chats SET name = ? WHERE id = ?", name, existing.id);
                continue;
            }
            // Un grupo que venía del Excel (sin jid) y se llama igual es el mismo grupo.
            const imported = db
                .all<{ id: number; name: string }>("SELECT id, name FROM chats WHERE jid IS NULL")
                .find((chat) => chatKey(chat.name) === chatKey(name));
            if (imported) {
                db.run("UPDATE chats SET jid = ?, name = ? WHERE id = ?", group.id, name, imported.id);
                linked++;
            } else {
                // Entra sin área y sin monitorear: el súper admin decide a cuál pertenece.
                db.run("INSERT INTO chats (name, jid, monitored, created_at) VALUES (?, ?, 0, ?)", name, group.id, nowIso());
                added++;
            }
        }
        return { found: groups.length, added, linked };
    });
    emitToAll("catalogs");
    res.json(summary);
});

// --- Grupos: la conexión es una sola, pero cada grupo pertenece a un área ---

whatsappRouter.get("/groups", (_req, res) => {
    res.json(
        db.all<{ id: number; name: string; jid: string | null; monitored: number; areaId: number | null; areaName: string | null; pending: number; incidents: number }>(
            `SELECT c.id, c.name, c.jid, c.monitored, c.area_id AS areaId, a.name AS areaName,
                    (SELECT COUNT(*) FROM reports r WHERE r.chat_id = c.id AND r.status = 'pending') AS pending,
                    (SELECT COUNT(*) FROM incident_chats l WHERE l.chat_id = c.id) AS incidents
             FROM chats c LEFT JOIN areas a ON a.id = c.area_id ORDER BY c.area_id IS NULL DESC, a.name, c.name`,
        ).map((row) => ({ ...row, monitored: Boolean(row.monitored) })),
    );
});

whatsappRouter.patch("/groups/:id", (req, res) => {
    const id = idParam(req);
    const input = z.object({ areaId: z.number().int().positive().nullable().optional(), monitored: z.boolean().optional() }).parse(req.body);
    const group = db.get<{ jid: string | null; area_id: number | null; monitored: number }>("SELECT jid, area_id, monitored FROM chats WHERE id = ?", id);
    if (!group) throw notFound("Grupo");

    const areaId = input.areaId === undefined ? group.area_id : input.areaId;
    const monitored = input.monitored ?? Boolean(group.monitored);
    if (input.areaId && !db.get("SELECT 1 FROM areas WHERE id = ? AND active = 1", input.areaId)) throw badRequest("Esa área no existe o está inactiva");
    if (monitored && areaId === null) throw badRequest("Asigna el grupo a un área antes de monitorearlo");
    if (monitored && !group.jid) throw badRequest("Este grupo viene del Excel y no está enlazado a un grupo de WhatsApp.");
    if (areaId === null && db.get("SELECT 1 FROM incident_chats WHERE chat_id = ? LIMIT 1", id)) throw badRequest("Este grupo ya tiene incidencias; muévelo a otra área en lugar de dejarlo sin área");

    const moved = areaId !== group.area_id;
    const pending = moved ? db.all<{ id: number }>("SELECT id FROM reports WHERE chat_id = ? AND status = 'pending'", id) : [];
    db.tx(() => {
        db.run("UPDATE chats SET area_id = ?, monitored = ? WHERE id = ?", areaId, monitored, id);
        // Lo aprobado se queda en su área; lo que falta revisar se va con el grupo.
        if (moved && areaId !== null) db.run("UPDATE reports SET area_id = ? WHERE chat_id = ? AND status = 'pending'", areaId, id);
    });
    for (const report of pending) {
        clearDraft(report.id);
        scheduleDraft(report.id);
    }
    emitToAll("catalogs");
    emitToAdmins("reports");
    res.json({ ok: true });
});

whatsappRouter.delete("/groups/:id", (req, res) => {
    const id = idParam(req);
    if (!db.get("SELECT 1 FROM chats WHERE id = ?", id)) throw notFound("Grupo");
    const uses = db.get<{ total: number }>(
        "SELECT (SELECT COUNT(*) FROM incident_chats WHERE chat_id = ?) + (SELECT COUNT(*) FROM reports WHERE chat_id = ?) AS total",
        id,
        id,
    )!.total;
    if (uses > 0) throw new HttpError(409, `Este grupo se usa en ${uses} registros de la bitácora. Deja de monitorearlo o únelo con otro.`);
    db.run("DELETE FROM chats WHERE id = ?", id);
    emitToAll("catalogs");
    res.json({ ok: true });
});

/** Enlaza un grupo que vino del Excel con el grupo real de WhatsApp. */
whatsappRouter.post("/groups/:id/merge", (req, res) => {
    const id = idParam(req);
    const { intoId } = z.object({ intoId: z.number().int().positive() }).parse(req.body);
    if (intoId === id) throw badRequest("Elige un grupo distinto");
    const source = db.get<{ jid: string | null; monitored: number; area_id: number | null }>("SELECT jid, monitored, area_id FROM chats WHERE id = ?", id);
    const target = db.get<{ jid: string | null; area_id: number | null }>("SELECT jid, area_id FROM chats WHERE id = ?", intoId);
    if (!source || !target) throw notFound("Grupo");
    if (source.jid && target.jid) throw badRequest("Los dos son grupos reales de WhatsApp; no se pueden unir");
    if (source.area_id !== null && target.area_id !== null && source.area_id !== target.area_id) throw badRequest("Los dos grupos deben ser de la misma área");
    db.tx(() => {
        db.run("UPDATE OR IGNORE incident_chats SET chat_id = ? WHERE chat_id = ?", intoId, id);
        db.run("UPDATE reports SET chat_id = ? WHERE chat_id = ?", intoId, id);
        db.run("DELETE FROM chats WHERE id = ?", id);
        if (source.jid) db.run("UPDATE chats SET jid = ?, monitored = ? WHERE id = ?", source.jid, source.monitored, intoId);
        if (target.area_id === null && source.area_id !== null) db.run("UPDATE chats SET area_id = ? WHERE id = ?", source.area_id, intoId);
    });
    emitToAll("catalogs");
    emitToAll("incidents");
    res.json({ ok: true });
});

// --- Webhook de Evolution (sin sesión: se autentica con el token de la URL) ---

export const webhookRouter = Router();

/** Procesa un evento de Evolution. Separado de la ruta para poder probarlo. */
export async function handleEvolutionEvent(body: Record<string, unknown>): Promise<string> {
    const event = parseEvolutionEvent(body);
    switch (event.type) {
        case "message": {
            const result = await ingestMessage(event.message);
            announceReport(result);
            return result.status === "stored" ? `guardado en reporte ${result.reportId}` : result.reason;
        }
        case "edit":
            return applyEdit(event.waId, event.text) ? "mensaje editado" : "edición de un mensaje desconocido";
        case "qr":
            emitToSuperAdmins("whatsapp", { qr: event.base64 });
            return "qr";
        case "connection":
            emitToSuperAdmins("whatsapp", { state: event.state });
            // Si el teléfono se desenlaza, los grupos dejan de registrarse sin
            // que nada falle a la vista. Es el aviso más importante del sistema.
            if (event.state === "close") {
                notifySuperAdmins({
                    kind: "whatsapp-down",
                    title: "WhatsApp se desconectó",
                    body: "Los mensajes de los grupos no se están registrando. Vuelve a enlazar el teléfono.",
                    link: "/config/whatsapp",
                    dedupeKey: `whatsapp-down:${Math.floor(Date.now() / 3_600_000)}`,
                });
            }
            return `conexión ${event.state}`;
        default:
            return event.reason;
    }
}

webhookRouter.post("/evolution", (req, res) => {
    if (req.query.token !== webhookToken()) {
        res.status(401).json({ error: "Token inválido" });
        return;
    }
    // Se contesta de inmediato: Evolution no debe esperar a que se guarde un video.
    res.json({ received: true });
    handleEvolutionEvent(req.body ?? {}).catch((error) => console.error("[webhook] error procesando evento:", error));
});
