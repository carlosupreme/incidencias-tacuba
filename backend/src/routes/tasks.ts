import { setTaskSubjects } from "../subjects.ts";
import { Router } from "express";
import { z } from "zod";
import { db } from "../db/database.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import { TASK_SELECT, announceChange, assertTaskRefs, logEvent, recomputeStatus, serializeTasks, type TaskRow } from "../incidents.ts";
import { notify, notifyAreaAdmins } from "../notifications.ts";
import { type AreaScope, areaLink, folioLabel, requireAreaAdmin, writesNeedArea } from "../scope.ts";
import { createTaskRequest } from "../taskRequests.ts";
import { localDate, nowIso } from "../time.ts";
import { dateString, idParam, queryNumber, queryString, taskFields } from "./helpers.ts";

export const tasksRouter = Router();
tasksRouter.use(writesNeedArea);

/**
 * Bandeja de tareas. Un supervisor sólo recibe las suyas, sin importar qué
 * filtro mande: el filtro por responsable es exclusivo del admin.
 */
tasksRouter.get("/", (req, res) => {
    const scope = req.scope!;
    const where = [scope.tasks("t"), "i.status != 'cancelada'"];
    const params: (string | number)[] = [];

    const assigneeId = scope.isAdmin ? queryNumber(req.query.assigneeId) : undefined;
    if (assigneeId) { where.push("t.assignee_id = ?"); params.push(assigneeId); }

    const status = queryString(req.query.status);
    if (status === "pendiente") where.push("t.status IN ('pendiente', 'en_revision')");
    else if (status === "realizada") where.push("t.status = 'realizada'");
    else if (status === "en_revision") where.push("t.status = 'en_revision'");
    else if (status === "atrasada") { where.push("t.status = 'pendiente' AND t.due_date < ?"); params.push(localDate()); }

    // Primero lo que urge: atrasadas y por vencer; lo ya realizado, de lo más reciente a lo más viejo.
    const order = status === "realizada"
        ? "t.completed_at DESC, t.id DESC"
        : "t.status = 'realizada', t.status = 'en_revision', (t.due_date IS NULL), t.due_date ASC, CASE i.priority WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END, t.id";
    const rows = db.all<TaskRow>(`${TASK_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 500`, ...params);
    res.json(serializeTasks(rows, scope.user.id));
});

/** Contadores para el menú y el encabezado de la bandeja. */
tasksRouter.get("/summary", (req, res) => {
    res.json(
        db.get(
            `SELECT COALESCE(SUM(t.status != 'realizada'), 0) AS pending,
                    COALESCE(SUM(t.status = 'en_revision'), 0) AS inReview,
                    COALESCE(SUM(t.status = 'pendiente' AND t.due_date < ?), 0) AS overdue
             FROM tasks t JOIN incidents i ON i.id = t.incident_id WHERE i.status != 'cancelada' AND ${req.scope!.tasks("t")}`,
            localDate(),
        ),
    );
});

function loadTask(scope: AreaScope, id: number) {
    const task = db.get<{ id: number; area_id: number; incident_id: number; assignee_id: number; status: string; topic: string; folio: number; code: string; incident_status: string }>(
        `SELECT t.id, t.area_id, t.incident_id, t.assignee_id, t.status, t.topic, i.folio, a.code, i.status AS incident_status
         FROM tasks t JOIN incidents i ON i.id = t.incident_id JOIN areas a ON a.id = t.area_id WHERE t.id = ? AND ${scope.on("t")}`,
        id,
    );
    if (!task) throw notFound("Tarea");
    return task;
}

const IN_REVIEW = "Esta tarea está en revisión; resuélvela primero en Apelaciones";

/**
 * Registrar el seguimiento: a quién se atendió y en qué fecha. Es lo único que
 * captura el supervisor, igual que las dos últimas columnas del Excel.
 */
tasksRouter.post("/:id/complete", (req, res) => {
    const scope = req.scope!;
    const user = scope.user;
    const input = z
        .object({
            subjectNames: z
                .array(z.string().trim().min(1).max(60))
                .max(20, "Son demasiados nombres; si fue todo un equipo, escribe el equipo")
                .refine((names) => names.length > 0, "Escribe a quién capacitaste, retroalimentaste o diste seguimiento"),
            doneDate: dateString,
            notes: z.string().trim().max(2000).default(""),
        })
        .parse(req.body);
    if (input.doneDate > localDate()) throw badRequest("La fecha en que se realizó no puede ser futura");

    const task = db.tx(() => {
        const current = loadTask(scope, idParam(req));
        if (!scope.isAdmin && current.assignee_id !== user.id) throw new HttpError(403, "Esta tarea está asignada a otra persona");
        if (current.incident_status === "cancelada") throw badRequest("La incidencia fue cancelada");
        if (current.status === "en_revision") throw new HttpError(409, IN_REVIEW);
        if (current.status === "realizada" && !scope.isAdmin) throw new HttpError(409, "Esta tarea ya estaba registrada como realizada");
        const subjects = setTaskSubjects(current.id, current.area_id, input.subjectNames).join(", ");
        db.run(
            "UPDATE tasks SET status = 'realizada', subjects = ?, done_date = ?, notes = ?, completed_by = ?, completed_at = ? WHERE id = ?",
            subjects, input.doneDate, input.notes, user.id, nowIso(), current.id,
        );
        recomputeStatus(current.incident_id);
        logEvent(current.incident_id, user.id, `Registró el seguimiento de una tarea (${subjects.slice(0, 80)})`);
        return current;
    });

    if (!scope.isAdmin) {
        notifyAreaAdmins(task.area_id, {
            kind: "task-done",
            title: `${user.name} atendió una tarea de la incidencia ${folioLabel(task.code, task.folio)}`,
            body: task.topic.slice(0, 180),
            link: areaLink(`/incidencias/${task.incident_id}`, task.area_id),
        });
    }
    announceChange();
    res.json({ ok: true });
});

/** Apelar: "esta tarea no es de mi supervisión". Pausa el plazo hasta que el admin decida. */
tasksRouter.post("/:id/appeal", (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(3, "Escribe por qué esta tarea no es de tu supervisión").max(1000) }).parse(req.body);
    const id = createTaskRequest(req.scope!, idParam(req), { kind: "appeal", reason });
    announceChange();
    res.status(201).json({ id });
});

/** Corregir: qué campo de la tarea está mal y por qué. */
tasksRouter.post("/:id/correct", (req, res) => {
    const input = z
        .object({
            field: z.enum(["action_type", "topic", "assignee", "due_date"], "Elige qué campo está mal"),
            reason: z.string().trim().min(3, "Escribe por qué ese campo está mal").max(1000),
        })
        .parse(req.body);
    const id = createTaskRequest(req.scope!, idParam(req), { kind: "correction", field: input.field, reason: input.reason });
    announceChange();
    res.status(201).json({ id });
});

tasksRouter.post("/:id/reopen", requireAreaAdmin, (req, res) => {
    const scope = req.scope!;
    const task = db.tx(() => {
        const current = loadTask(scope, idParam(req));
        if (current.status !== "realizada") throw badRequest("La tarea no está realizada");
        db.run("UPDATE tasks SET status = 'pendiente', done_date = NULL, completed_by = NULL, completed_at = NULL WHERE id = ?", current.id);
        recomputeStatus(current.incident_id);
        logEvent(current.incident_id, req.user!.id, "Reabrió una tarea");
        return current;
    });
    notify(task.assignee_id, {
        kind: "task-reopened",
        title: `Se reabrió una tarea de la incidencia ${folioLabel(task.code, task.folio)}`,
        body: task.topic.slice(0, 180),
        link: areaLink(`/tareas?tarea=${task.id}`, task.area_id),
    });
    announceChange();
    res.json({ ok: true });
});

tasksRouter.patch("/:id", requireAreaAdmin, (req, res) => {
    const scope = req.scope!;
    const input = z.object(taskFields).parse(req.body);
    const reassigned = db.tx(() => {
        const current = loadTask(scope, idParam(req));
        if (current.status === "en_revision") throw new HttpError(409, IN_REVIEW);
        assertTaskRefs(current.area_id, input);
        db.run(
            "UPDATE tasks SET action_type_id = ?, topic = ?, assignee_id = ?, due_date = ? WHERE id = ?",
            input.actionTypeId, input.topic, input.assigneeId, input.dueDate, current.id,
        );
        logEvent(current.incident_id, req.user!.id, "Editó una tarea");
        return current.assignee_id !== input.assigneeId && current.status === "pendiente" ? current : null;
    });
    if (reassigned) {
        notify(input.assigneeId, {
            kind: "task-assigned",
            title: `Nueva tarea en la incidencia ${folioLabel(reassigned.code, reassigned.folio)}`,
            body: input.topic.slice(0, 180),
            link: areaLink(`/tareas?tarea=${reassigned.id}`, reassigned.area_id),
        });
    }
    announceChange();
    res.json({ ok: true });
});

tasksRouter.delete("/:id", requireAreaAdmin, (req, res) => {
    db.tx(() => {
        const current = loadTask(req.scope!, idParam(req));
        db.run("DELETE FROM tasks WHERE id = ?", current.id);
        recomputeStatus(current.incident_id);
        logEvent(current.incident_id, req.user!.id, `Eliminó una tarea: ${current.topic.slice(0, 80)}`);
    });
    announceChange();
    res.json({ ok: true });
});
