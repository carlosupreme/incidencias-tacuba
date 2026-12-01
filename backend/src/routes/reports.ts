import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import { z } from "zod";
import { clearDraft, draftsFor, scheduleDraft } from "../ai/drafts.ts";
import { getAiProvider } from "../ai/infra/index.ts";
import { db } from "../db/database.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import {
    addChat, announceChange, createIncident, createTask, logEvent, serializeMessage, type MessageRow,
} from "../incidents.ts";
import { type AreaScope, folioLabel, requireArea, requireAreaAdmin } from "../scope.ts";
import { emitToAdmins } from "../sse.ts";
import { nowIso } from "../time.ts";
import { findDuplicates } from "../whatsapp/duplicates.ts";
import { mediaRoot } from "../whatsapp/ingest.ts";
import { suggestClients, suggestDescription, suggestReporter } from "../whatsapp/suggest.ts";
import { idParam, incidentFields, queryString, taskFields } from "./helpers.ts";

export const reportsRouter = Router();
reportsRouter.use(requireAreaAdmin);

interface ReportRow {
    id: number;
    area_id: number;
    chat_id: number;
    chat_name: string;
    sender_name: string;
    sender_phone: string | null;
    first_at: string;
    last_at: string;
    status: string;
    reject_reason: string;
    incident_id: number | null;
    folio: number | null;
    reviewed_at: string | null;
}

const REPORT_SELECT = `
    SELECT r.id, r.area_id, r.chat_id, c.name AS chat_name, r.sender_name, r.sender_phone, r.first_at, r.last_at, r.status,
           r.reject_reason, r.incident_id, i.folio, r.reviewed_at
    FROM reports r JOIN chats c ON c.id = r.chat_id LEFT JOIN incidents i ON i.id = r.incident_id`;

function pendingReport(scope: AreaScope, id: number): ReportRow {
    const report = db.get<ReportRow>(`${REPORT_SELECT} WHERE r.id = ? AND ${scope.on("r")}`, id);
    if (!report) throw notFound("Reporte");
    if (report.status !== "pending") throw new HttpError(409, "Este reporte ya fue revisado");
    return report;
}

/** El contador del menú también funciona en "Todas las áreas". */
reportsRouter.get("/count", (req, res) => {
    res.json(db.get(`SELECT COUNT(*) AS pending FROM reports r WHERE r.status = 'pending' AND ${req.scope!.on("r")}`));
});

// La bandeja siempre se trabaja dentro de un área.
reportsRouter.use(requireArea);

reportsRouter.get("/", (req, res) => {
    const status = queryString(req.query.status) === "rejected" ? "rejected" : "pending";
    const reports = db.all<ReportRow>(
        `${REPORT_SELECT} WHERE r.status = ? AND ${req.scope!.on("r")} ORDER BY r.first_at ${status === "pending" ? "ASC" : "DESC"} LIMIT 200`,
        status,
    );
    const drafts = draftsFor(reports.map((report) => report.id));
    const clients = status === "pending" ? db.all<{ id: number; name: string }>("SELECT id, name FROM clients WHERE active = 1") : [];

    res.json(
        reports.map((report) => {
            const messages = db.all<MessageRow>("SELECT * FROM messages WHERE report_id = ? ORDER BY sent_at, id", report.id);
            const texts = messages.map((message) => message.text).filter(Boolean);
            const text = texts.join("\n");
            const base = {
                id: report.id,
                chat: { id: report.chat_id, name: report.chat_name },
                senderName: report.sender_name,
                senderPhone: report.sender_phone,
                firstAt: report.first_at,
                lastAt: report.last_at,
                status: report.status,
                rejectReason: report.reject_reason,
                reviewedAt: report.reviewed_at,
                messages: messages.map(serializeMessage),
            };
            if (status !== "pending") return base;
            return {
                ...base,
                suggestion: {
                    description: suggestDescription(texts),
                    reporter: suggestReporter(texts, report.sender_name),
                    clientIds: suggestClients(text, clients),
                    reportedAt: report.first_at,
                },
                draft: drafts.get(report.id) ?? null,
                duplicates: findDuplicates(
                    report,
                    text,
                    messages.map((message) => message.media_sha256).filter((hash): hash is string => Boolean(hash)),
                ),
            };
        }),
    );
});

/** Aprobar: el reporte se convierte en incidencia con folio y, de una vez, con sus tareas. */
reportsRouter.post("/:id/approve", (req, res) => {
    const id = idParam(req);
    const input = z.object({ ...incidentFields, tasks: z.array(z.object(taskFields)).max(10).default([]) }).parse(req.body);
    const userId = req.user!.id;

    const incident = db.tx(() => {
        const report = pendingReport(req.scope!, id);
        const created = createIncident({ ...input, chatIds: [report.chat_id] }, userId, "whatsapp", report.area_id);
        db.run("UPDATE reports SET status = 'approved', incident_id = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?", created.id, userId, nowIso(), id);
        logEvent(created.id, userId, `Aprobó el reporte de WhatsApp (${report.chat_name})`);
        for (const task of input.tasks) createTask(created.id, task, userId);
        return created;
    });

    clearDraft(id);
    emitToAdmins("reports");
    announceChange();
    res.status(201).json(incident);
});

reportsRouter.post("/:id/reject", (req, res) => {
    const id = idParam(req);
    const { reason } = z.object({ reason: z.string().trim().max(300).default("") }).parse(req.body ?? {});
    pendingReport(req.scope!, id);
    db.run("UPDATE reports SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?", reason, req.user!.id, nowIso(), id);
    clearDraft(id);
    emitToAdmins("reports");
    res.json({ ok: true });
});

reportsRouter.post("/reject-many", (req, res) => {
    const { ids } = z.object({ ids: z.array(z.number().int().positive()).min(1).max(200) }).parse(req.body);
    const now = nowIso();
    const rejected = db.tx(() =>
        ids.reduce(
            (count, id) =>
                count + db.run("UPDATE reports SET status = 'rejected', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending' AND area_id = ?", req.user!.id, now, id, req.scope!.areaId).changes,
            0,
        ),
    );
    for (const id of ids) if (db.get("SELECT 1 FROM reports WHERE id = ? AND status = 'rejected' AND area_id = ?", id, req.scope!.areaId)) clearDraft(id);
    emitToAdmins("reports");
    res.json({ rejected });
});

/** Deshacer un rechazo: vuelve a la bandeja. */
reportsRouter.post("/:id/restore", (req, res) => {
    const id = idParam(req);
    const changed = db.run(
        "UPDATE reports SET status = 'pending', reject_reason = '', reviewed_by = NULL, reviewed_at = NULL WHERE id = ? AND status = 'rejected' AND area_id = ?",
        id,
        req.scope!.areaId,
    ).changes;
    if (!changed) throw new HttpError(409, "Sólo se pueden recuperar reportes rechazados");
    scheduleDraft(id, 0);
    emitToAdmins("reports");
    res.json({ ok: true });
});

/** Duplicado: el reporte se une a una incidencia que ya existe, sin gastar otro folio. */
reportsRouter.post("/:id/merge", (req, res) => {
    const id = idParam(req);
    const { incidentId } = z.object({ incidentId: z.number().int().positive() }).parse(req.body);
    const folio = db.tx(() => {
        const report = pendingReport(req.scope!, id);
        const incident = db.get<{ folio: number; code: string }>(
            "SELECT i.folio, a.code FROM incidents i JOIN areas a ON a.id = i.area_id WHERE i.id = ? AND i.area_id = ?",
            incidentId,
            report.area_id,
        );
        if (!incident) throw notFound("Incidencia");
        db.run("UPDATE reports SET status = 'merged', incident_id = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?", incidentId, req.user!.id, nowIso(), id);
        addChat(incidentId, report.chat_id);
        logEvent(incidentId, req.user!.id, `Unió un reporte duplicado del grupo ${report.chat_name}`);
        return folioLabel(incident.code, incident.folio);
    });
    clearDraft(id);
    emitToAdmins("reports");
    announceChange();
    res.json({ folio });
});

/** Separar: cuando una persona mandó dos incidencias seguidas y quedaron juntas. */
reportsRouter.post("/:id/split", (req, res) => {
    const id = idParam(req);
    const { messageIds } = z.object({ messageIds: z.array(z.number().int().positive()).min(1).max(100) }).parse(req.body);
    const newId = db.tx(() => {
        pendingReport(req.scope!, id);
        const all = db.all<{ id: number; sender_jid: string; sender_name: string }>("SELECT id, sender_jid, sender_name FROM messages WHERE report_id = ? ORDER BY sent_at, id", id);
        const moving = all.filter((message) => messageIds.includes(message.id));
        if (moving.length === 0) throw badRequest("Elige los mensajes que quieres separar");
        if (moving.length >= all.length) throw badRequest("Deja al menos un mensaje en el reporte original");

        const created = db.run(
            `INSERT INTO reports (area_id, chat_id, sender_jid, sender_name, sender_phone, first_at, last_at, created_at)
             SELECT area_id, chat_id, sender_jid, sender_name, sender_phone, first_at, last_at, ? FROM reports WHERE id = ?`,
            nowIso(),
            id,
        ).id;
        for (const message of moving) db.run("UPDATE messages SET report_id = ? WHERE id = ?", created, message.id);
        syncSender(created);
        syncSender(id);
        return created;
    });
    for (const reportId of [id, newId]) scheduleDraft(reportId, 0);
    emitToAdmins("reports");
    res.status(201).json({ id: newId });
});

/** Fechas y remitente del reporte salen de sus mensajes, también después de separar o juntar. */
function syncSender(reportId: number) {
    const first = db.get<{ sender_jid: string; sender_name: string }>("SELECT sender_jid, sender_name FROM messages WHERE report_id = ? ORDER BY sent_at, id LIMIT 1", reportId)!;
    const phone = first.sender_jid.endsWith("@s.whatsapp.net") ? first.sender_jid.split("@")[0]! : null;
    db.run(
        `UPDATE reports SET sender_jid = ?, sender_name = ?, sender_phone = ?,
                first_at = (SELECT MIN(sent_at) FROM messages WHERE report_id = ?),
                last_at = (SELECT MAX(sent_at) FROM messages WHERE report_id = ?) WHERE id = ?`,
        first.sender_jid, first.sender_name, phone, reportId, reportId, reportId,
    );
}

/**
 * Juntar: lo contrario de separar. Sólo reportes pendientes del mismo grupo; si
 * es lo mismo en otro grupo, eso es un duplicado y se une a la incidencia.
 */
reportsRouter.post("/join", (req, res) => {
    const { ids } = z.object({ ids: z.array(z.number().int().positive()).min(2, "Elige al menos dos reportes").max(30) }).parse(req.body);
    const unique = [...new Set(ids)];
    if (unique.length < 2) throw badRequest("Elige al menos dos reportes");
    const target = db.tx(() => {
        const reports = unique.map((id) => pendingReport(req.scope!, id)).sort((a, b) => a.first_at.localeCompare(b.first_at));
        if (new Set(reports.map((report) => report.chat_id)).size > 1) throw badRequest("Sólo se pueden juntar reportes del mismo grupo");
        const [first, ...rest] = reports;
        for (const report of rest) {
            db.run("UPDATE messages SET report_id = ? WHERE report_id = ?", first!.id, report.id);
            clearDraft(report.id);
            db.run("DELETE FROM reports WHERE id = ?", report.id);
        }
        syncSender(first!.id);
        return first!.id;
    });
    scheduleDraft(target, 0);
    emitToAdmins("reports");
    res.json({ id: target });
});

/** Volver a pedirle a la IA la propuesta de un reporte. */
reportsRouter.post("/:id/regenerate", (req, res) => {
    const id = idParam(req);
    pendingReport(req.scope!, id);
    if (!getAiProvider()) throw new HttpError(503, "La IA no está configurada en el servidor");
    scheduleDraft(id, 0);
    emitToAdmins("reports");
    res.json({ ok: true });
});

/** Borra para siempre los reportes rechazados hace más de `days` días, con sus archivos. */
export async function purgeRejectedReports(days = 30): Promise<number> {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const files = db.all<{ media_path: string }>(
        `SELECT m.media_path FROM messages m JOIN reports r ON r.id = m.report_id
         WHERE r.status = 'rejected' AND r.reviewed_at < ? AND m.media_path IS NOT NULL`,
        cutoff,
    );
    const { changes } = db.run("DELETE FROM reports WHERE status = 'rejected' AND reviewed_at < ?", cutoff);
    await Promise.all(files.map((file) => fs.rm(path.join(mediaRoot(), file.media_path), { force: true })));
    return changes;
}
