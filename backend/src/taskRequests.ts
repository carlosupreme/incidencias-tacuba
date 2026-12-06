import { db } from "./db/database.ts";
import { HttpError, badRequest, notFound } from "./errors.ts";
import { assertTaskRefs, logEvent } from "./incidents.ts";
import { notify, notifyAreaAdmins } from "./notifications.ts";
import { areaLink, folioLabel, isInArea, type AreaScope } from "./scope.ts";
import { type CaptureInfo, offlineNote } from "./taskActions.ts";
import { addDays, isDate, localDate, nowIso } from "./time.ts";

/**
 * Apelar: "esta tarea no es de mi supervisión".
 * Corregir: "este campo de la tarea está mal, y por qué".
 *
 * Las dos llegan a la bandeja de apelaciones del admin y pausan el plazo: la
 * tarea pasa a `en_revision`, no cuenta como atrasada y no se puede cerrar.
 */
export type RequestKind = "appeal" | "correction";
export type TaskField = "action_type" | "topic" | "assignee" | "due_date";

export const FIELD_LABELS: Record<TaskField, string> = {
    action_type: "Acción a realizar",
    topic: "Qué debe hacer",
    assignee: "Responsable",
    due_date: "Fecha límite",
};

interface TaskFacts {
    id: number;
    area_id: number;
    incident_id: number;
    assignee_id: number;
    action_type_id: number;
    topic: string;
    due_date: string | null;
    status: string;
    folio: number;
    code: string;
    incident_status: string;
}

const TASK_FACTS = `
    SELECT t.id, t.area_id, t.incident_id, t.assignee_id, t.action_type_id, t.topic, t.due_date, t.status,
           i.folio, a.code, i.status AS incident_status
    FROM tasks t JOIN incidents i ON i.id = t.incident_id JOIN areas a ON a.id = t.area_id`;

export function createTaskRequest(scope: AreaScope, taskId: number, input: { kind: RequestKind; field?: TaskField | null; reason: string }, capture?: CaptureInfo): number {
    const user = scope.user;
    const result = db.tx(() => {
        const task = db.get<TaskFacts>(`${TASK_FACTS} WHERE t.id = ? AND ${scope.on("t")}`, taskId);
        if (!task) throw notFound("Tarea");
        if (user.role !== "supervisor" || task.assignee_id !== user.id) throw new HttpError(403, "Sólo el supervisor asignado puede hacer esto");
        if (task.incident_status === "cancelada") throw badRequest("La incidencia fue cancelada");
        if (task.status === "en_revision") throw new HttpError(409, "Esta tarea ya está en revisión con el administrador");
        if (task.status !== "pendiente") throw new HttpError(409, "Esta tarea ya está realizada");

        if (input.kind === "appeal") {
            if (db.get("SELECT 1 FROM task_requests WHERE task_id = ? AND requested_by = ? AND kind = 'appeal'", task.id, user.id)) {
                throw new HttpError(409, "Ya apelaste esta tarea; no se puede apelar otra vez");
            }
        } else {
            if (!input.field) throw badRequest("Elige qué campo está mal");
            if (db.get("SELECT 1 FROM task_requests WHERE task_id = ? AND requested_by = ? AND kind = 'correction' AND field = ? AND status = 'rejected'", task.id, user.id, input.field)) {
                throw new HttpError(409, "El administrador ya rechazó una corrección de ese campo");
            }
        }

        const id = db.run(
            `INSERT INTO task_requests (area_id, task_id, kind, field, reason, requested_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            task.area_id,
            task.id,
            input.kind,
            input.kind === "correction" ? input.field : null,
            input.reason,
            user.id,
            nowIso(),
        ).id;
        db.run("UPDATE tasks SET status = 'en_revision' WHERE id = ?", task.id);
        logEvent(
            task.incident_id,
            user.id,
            (input.kind === "appeal" ? `Apeló una tarea: ${input.reason.slice(0, 160)}` : `Pidió corregir "${FIELD_LABELS[input.field!]}": ${input.reason.slice(0, 160)}`) + offlineNote(capture),
        );
        return { id, task };
    });

    const label = folioLabel(result.task.code, result.task.folio);
    notifyAreaAdmins(result.task.area_id, {
        kind: input.kind === "appeal" ? "task-appeal" : "task-correction",
        title: input.kind === "appeal" ? `${user.name} apeló una tarea de ${label}` : `${user.name} pidió corregir una tarea de ${label}`,
        body: input.reason.slice(0, 180),
        link: areaLink("/apelaciones", result.task.area_id),
    });
    return result.id;
}

interface RequestRow {
    id: number;
    area_id: number;
    area_name: string;
    area_code: string;
    task_id: number;
    kind: RequestKind;
    field: TaskField | null;
    reason: string;
    status: string;
    requested_by: number;
    requester_name: string;
    resolver_name: string | null;
    resolution_note: string;
    resolved_at: string | null;
    created_at: string;
    incident_id: number;
    folio: number;
    incident_description: string;
    action_type_id: number;
    action_type_name: string;
    topic: string;
    assignee_id: number;
    assignee_name: string;
    due_date: string | null;
}

const REQUEST_SELECT = `
    SELECT q.id, q.area_id, ar.name AS area_name, ar.code AS area_code, q.task_id, q.kind, q.field, q.reason, q.status, q.requested_by,
           ru.name AS requester_name, xu.name AS resolver_name, q.resolution_note, q.resolved_at, q.created_at,
           t.incident_id, i.folio, i.description AS incident_description, t.action_type_id, a.name AS action_type_name, t.topic,
           t.assignee_id, au.name AS assignee_name, t.due_date
    FROM task_requests q JOIN tasks t ON t.id = q.task_id JOIN incidents i ON i.id = t.incident_id
    JOIN areas ar ON ar.id = q.area_id JOIN action_types a ON a.id = t.action_type_id
    JOIN users ru ON ru.id = q.requested_by JOIN users au ON au.id = t.assignee_id LEFT JOIN users xu ON xu.id = q.resolved_by`;

const daysSince = (iso: string, today: string) => {
    const [y, m, d] = today.split("-").map(Number);
    const from = new Date(iso);
    const start = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
    return Math.max(0, Math.round((new Date(y!, m! - 1, d!).getTime() - start) / 86_400_000));
};

/** Pausar es exactamente eso: al resolver, la fecha se recorre los días que estuvo detenida. */
function shiftedDue(dueDate: string | null, createdAt: string, today: string): string | null {
    return dueDate ? addDays(dueDate, daysSince(createdAt, today)) : null;
}

export function listTaskRequests(scope: AreaScope, status: "pending" | "resolved") {
    const today = localDate();
    const rows = db.all<RequestRow>(
        `${REQUEST_SELECT} WHERE ${scope.on("q")} AND i.status != 'cancelada' AND ${status === "pending" ? "q.status = 'pending'" : "q.status != 'pending'"}
         ORDER BY ${status === "pending" ? "q.created_at ASC" : "q.resolved_at DESC"} LIMIT 200`,
    );
    return rows.map((row) => ({
        id: row.id,
        area: { id: row.area_id, name: row.area_name, code: row.area_code },
        kind: row.kind,
        field: row.field,
        fieldLabel: row.field ? FIELD_LABELS[row.field] : null,
        reason: row.reason,
        status: row.status,
        requester: { id: row.requested_by, name: row.requester_name },
        resolverName: row.resolver_name,
        resolutionNote: row.resolution_note,
        resolvedAt: row.resolved_at,
        createdAt: row.created_at,
        pausedDays: daysSince(row.created_at, today),
        suggestedDueDate: shiftedDue(row.due_date, row.created_at, today),
        task: {
            id: row.task_id,
            incidentId: row.incident_id,
            folioLabel: folioLabel(row.area_code, row.folio),
            incidentDescription: row.incident_description,
            actionType: { id: row.action_type_id, name: row.action_type_name },
            topic: row.topic,
            assignee: { id: row.assignee_id, name: row.assignee_name },
            dueDate: row.due_date,
        },
    }));
}

export const pendingRequestCount = (scope: AreaScope) =>
    db.get<{ total: number }>(
        `SELECT COUNT(*) AS total FROM task_requests q JOIN tasks t ON t.id = q.task_id JOIN incidents i ON i.id = t.incident_id
         WHERE ${scope.on("q")} AND q.status = 'pending' AND i.status != 'cancelada'`,
    )!.total;

export interface Resolution {
    decision: "accept" | "reject";
    note?: string;
    actionTypeId?: number;
    topic?: string;
    assigneeId?: number;
    dueDate?: string | null;
}

export function resolveTaskRequest(scope: AreaScope, requestId: number, input: Resolution) {
    const admin = scope.user;
    const note = input.note?.trim() ?? "";
    if (input.decision === "reject" && !note) throw badRequest("Escribe el motivo del rechazo; el supervisor lo va a ver");
    if (input.dueDate && (!isDate(input.dueDate) || input.dueDate < localDate())) throw badRequest("La fecha límite no puede ser pasada");

    const outcome = db.tx(() => {
        const request = db.get<RequestRow>(`${REQUEST_SELECT} WHERE q.id = ? AND ${scope.on("q")}`, requestId);
        if (!request) throw notFound("Solicitud");
        if (request.status !== "pending") throw new HttpError(409, "Esta solicitud ya fue resuelta");

        const today = localDate();
        let assigneeId = request.assignee_id;
        let actionTypeId = request.action_type_id;
        let topic = request.topic;
        // La fecha elegida manda; si no hay, se recorre lo que estuvo en pausa.
        let dueDate = input.dueDate !== undefined ? input.dueDate : shiftedDue(request.due_date, request.created_at, today);

        if (input.decision === "accept") {
            if (request.kind === "appeal" || request.field === "assignee") {
                if (!input.assigneeId) throw badRequest("Elige a quién se reasigna");
                if (input.assigneeId === request.assignee_id) throw badRequest("Elige a una persona distinta");
                if (!isInArea(input.assigneeId, request.area_id)) throw badRequest("Esa persona no pertenece a esta área");
                assigneeId = input.assigneeId;
            } else if (request.field === "action_type") {
                if (!input.actionTypeId) throw badRequest("Elige la acción correcta");
                actionTypeId = input.actionTypeId;
            } else if (request.field === "topic") {
                if (!input.topic?.trim()) throw badRequest("Escribe qué debe hacer");
                topic = input.topic.trim();
            } else if (request.field === "due_date") {
                if (!input.dueDate) throw badRequest("Elige la fecha correcta");
                dueDate = input.dueDate;
            }
            assertTaskRefs(request.area_id, { actionTypeId, assigneeId });
        }

        db.run(
            "UPDATE tasks SET status = 'pendiente', action_type_id = ?, topic = ?, assignee_id = ?, due_date = ? WHERE id = ?",
            actionTypeId,
            topic,
            assigneeId,
            dueDate,
            request.task_id,
        );
        db.run(
            "UPDATE task_requests SET status = ?, resolved_by = ?, resolution_note = ?, resolved_at = ? WHERE id = ?",
            input.decision === "accept" ? "accepted" : "rejected",
            admin.id,
            note,
            nowIso(),
            request.id,
        );

        const what = request.kind === "appeal" ? "la apelación" : `la corrección de "${FIELD_LABELS[request.field!]}"`;
        const newAssignee = assigneeId !== request.assignee_id ? db.get<{ name: string }>("SELECT name FROM users WHERE id = ?", assigneeId)!.name : null;
        logEvent(
            request.incident_id,
            admin.id,
            input.decision === "accept"
                ? `Aceptó ${what}${newAssignee ? ` y reasignó a ${newAssignee}` : ""}${note ? `: ${note}` : ""}`
                : `Rechazó ${what}: ${note}`,
        );
        return { request, assigneeId, topic };
    });

    const { request } = outcome;
    const label = folioLabel(request.area_code, request.folio);
    const link = areaLink(`/tareas?tarea=${request.task_id}`, request.area_id);
    const noun = request.kind === "appeal" ? "apelación" : "corrección";
    notify(request.requested_by, {
        kind: "task-request-resolved",
        title: input.decision === "accept" ? `Se aceptó tu ${noun} en ${label}` : `Se rechazó tu ${noun} en ${label}`,
        body: note || request.topic.slice(0, 180),
        link,
    });
    if (outcome.assigneeId !== request.assignee_id) {
        notify(outcome.assigneeId, {
            kind: "task-assigned",
            title: `Nueva tarea en la incidencia ${label}`,
            body: outcome.topic.slice(0, 180),
            link: areaLink(`/tareas?tarea=${request.task_id}`, request.area_id),
        });
    }
}
