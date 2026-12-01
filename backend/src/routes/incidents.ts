import path from "node:path";
import { Router } from "express";
import { z } from "zod";
import { db } from "../db/database.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import {
    announceChange, createIncident, createTask, getIncident, listIncidents, logEvent, recomputeStatus, updateIncident,
} from "../incidents.ts";
import { requireAreaAdmin, userAreas, writesNeedArea } from "../scope.ts";
import { nowIso } from "../time.ts";
import { mediaRoot } from "../whatsapp/ingest.ts";
import { idParam, ids, incidentFields, queryNumber, queryString, taskFields } from "./helpers.ts";

export const incidentsRouter = Router();
export const mediaRouter = Router();

incidentsRouter.use(writesNeedArea);

incidentsRouter.get("/", (req, res) => {
    const q = req.query;
    res.json(
        listIncidents(req.scope!, {
            search: queryString(q.search),
            status: queryString(q.status),
            priority: queryString(q.priority),
            clientId: queryNumber(q.clientId),
            departmentId: queryNumber(q.departmentId),
            categoryId: queryNumber(q.categoryId),
            chatId: queryNumber(q.chatId),
            from: queryString(q.from),
            to: queryString(q.to),
            page: queryNumber(q.page),
            pageSize: queryNumber(q.pageSize),
        }),
    );
});

incidentsRouter.get("/:id", (req, res) => {
    res.json(getIncident(req.scope!, idParam(req)));
});

const incidentSchema = z.object({ ...incidentFields, chatIds: ids });

/** Alta manual: incidencias que no llegaron por WhatsApp. Pasa por el admin, igual que las demás. */
incidentsRouter.post("/", requireAreaAdmin, (req, res) => {
    const input = z.object({ ...incidentFields, chatIds: ids, tasks: z.array(z.object(taskFields)).max(10).default([]) }).parse(req.body);
    const userId = req.user!.id;
    const incident = db.tx(() => {
        const created = createIncident(input, userId, "manual", req.scope!.areaId);
        logEvent(created.id, userId, "Registró la incidencia manualmente");
        for (const task of input.tasks) createTask(created.id, task, userId);
        return created;
    });
    announceChange();
    res.status(201).json(incident);
});

incidentsRouter.patch("/:id", requireAreaAdmin, (req, res) => {
    updateIncident(req.scope!, idParam(req), incidentSchema.parse(req.body), req.user!.id);
    announceChange();
    res.json({ ok: true });
});

/**
 * Cancelar en vez de borrar: el folio no se reutiliza ni deja un hueco sin
 * explicación. La incidencia sale de los indicadores y de las bandejas.
 */
incidentsRouter.post("/:id/cancel", requireAreaAdmin, (req, res) => {
    const id = idParam(req);
    const { reason } = z.object({ reason: z.string().trim().max(300).default("") }).parse(req.body ?? {});
    if (!db.run("UPDATE incidents SET status = 'cancelada', updated_at = ? WHERE id = ? AND status != 'cancelada' AND area_id = ?", nowIso(), id, req.scope!.areaId).changes) {
        throw badRequest("La incidencia no existe o ya estaba cancelada");
    }
    logEvent(id, req.user!.id, reason ? `Canceló la incidencia: ${reason}` : "Canceló la incidencia");
    announceChange();
    res.json({ ok: true });
});

incidentsRouter.post("/:id/reactivate", requireAreaAdmin, (req, res) => {
    const id = idParam(req);
    if (!db.run("UPDATE incidents SET status = 'abierta', updated_at = ? WHERE id = ? AND status = 'cancelada' AND area_id = ?", nowIso(), id, req.scope!.areaId).changes) {
        throw badRequest("La incidencia no está cancelada");
    }
    recomputeStatus(id);
    logEvent(id, req.user!.id, "Reactivó la incidencia");
    announceChange();
    res.json({ ok: true });
});

incidentsRouter.post("/:id/tasks", requireAreaAdmin, (req, res) => {
    const incidentId = idParam(req);
    if (!db.get("SELECT 1 FROM incidents WHERE id = ? AND area_id = ?", incidentId, req.scope!.areaId)) throw notFound("Incidencia");
    const id = createTask(incidentId, z.object(taskFields).parse(req.body), req.user!.id);
    announceChange();
    res.status(201).json({ id });
});

// --- Fotos, videos y audios ---

mediaRouter.get("/:id", (req, res) => {
    // <img> y <video> no mandan cabeceras: se valida contra todas las áreas del usuario.
    const message = db.get<{ media_path: string | null; media_mime: string | null; media_name: string | null; incident_id: number | null; area_id: number }>(
        `SELECT m.media_path, m.media_mime, m.media_name, r.incident_id, r.area_id
         FROM messages m JOIN reports r ON r.id = m.report_id WHERE m.id = ?`,
        idParam(req),
    );
    if (!message?.media_path) throw notFound("Archivo");
    if (!userAreas(req.user!.id).some((area) => area.id === message.area_id)) throw new HttpError(403, "Sin acceso a este archivo");
    if (req.user!.role !== "admin") {
        const own = message.incident_id && db.get("SELECT 1 FROM tasks WHERE incident_id = ? AND assignee_id = ?", message.incident_id, req.user!.id);
        if (!own) throw new HttpError(403, "Sin acceso a este archivo");
    }
    const root = mediaRoot();
    const file = path.resolve(root, message.media_path);
    if (!file.startsWith(root + path.sep)) throw notFound("Archivo");

    if (message.media_mime) res.type(message.media_mime);
    // Lo que no es imagen/video/audio se descarga; nunca se muestra dentro de la app.
    const inline = /^(image|video|audio)\//.test(message.media_mime ?? "");
    const name = (message.media_name ?? path.basename(file)).replace(/[^\w.\- ]/g, "_");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${name}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.sendFile(file, (error) => {
        if (error && !res.headersSent) res.status(404).json({ error: "El archivo ya no está en el servidor" });
    });
});
