import { z } from "zod";
import { db } from "./db/database.ts";
import { HttpError, badRequest, notFound } from "./errors.ts";
import { logEvent, recomputeStatus } from "./incidents.ts";
import { notifyAreaAdmins } from "./notifications.ts";
import { type AreaScope, areaLink, folioLabel } from "./scope.ts";
import { setTaskSubjects } from "./subjects.ts";
import { localDate, localStamp, nowIso } from "./time.ts";
import { dateString } from "./routes/helpers.ts";

/** Lo que el supervisor captura al registrar el seguimiento. */
export const completeInput = z.object({
    subjectNames: z
        .array(z.string().trim().min(1).max(60))
        .max(20, "Son demasiados nombres; si fue todo un equipo, escribe el equipo")
        .refine((names) => names.length > 0, "Escribe a quién capacitaste, retroalimentaste o diste seguimiento"),
    doneDate: dateString,
    notes: z.string().trim().max(2000).default(""),
});
export type CompleteInput = z.infer<typeof completeInput>;

export const appealInput = z.object({ reason: z.string().trim().min(3, "Escribe por qué esta tarea no es de tu supervisión").max(1000) });

export const correctInput = z.object({
    field: z.enum(["action_type", "topic", "assignee", "due_date"], "Elige qué campo está mal"),
    reason: z.string().trim().min(3, "Escribe por qué ese campo está mal").max(1000),
});

/** Si llegó tarde porque no había red, y cuándo se capturó (nulo si el reloj del teléfono no es confiable). */
export interface CaptureInfo {
    offline: boolean;
    recordedAt: string | null;
}

/** "Capturado sin conexión el 5 dic, 10:12". */
export const captureText = (capture: CaptureInfo) => `Capturado sin conexión${capture.recordedAt ? ` el ${localStamp(capture.recordedAt)}` : ""}`;

/** Lo que se agrega al historial cuando llegó tarde. */
export const offlineNote = (capture?: CaptureInfo) => (capture?.offline ? ` · ${captureText(capture).toLowerCase()}` : "");

export interface TaskFacts {
    id: number;
    area_id: number;
    incident_id: number;
    assignee_id: number;
    status: string;
    topic: string;
    folio: number;
    code: string;
    incident_status: string;
}

export function loadTask(scope: AreaScope, id: number): TaskFacts {
    const task = db.get<TaskFacts>(
        `SELECT t.id, t.area_id, t.incident_id, t.assignee_id, t.status, t.topic, i.folio, a.code, i.status AS incident_status
         FROM tasks t JOIN incidents i ON i.id = t.incident_id JOIN areas a ON a.id = t.area_id WHERE t.id = ? AND ${scope.on("t")}`,
        id,
    );
    if (!task) throw notFound("Tarea");
    return task;
}

export const IN_REVIEW = "Esta tarea está en revisión; resuélvela primero en Apelaciones";

/**
 * Registrar el seguimiento: a quién se atendió y en qué fecha. Es lo único que
 * captura el supervisor, igual que las dos últimas columnas del Excel.
 */
export function completeTask(scope: AreaScope, taskId: number, input: CompleteInput, capture?: CaptureInfo) {
    const user = scope.user;
    const today = localDate();
    // Un teléfono con el reloj adelantado no debe perder lo que capturó sin red.
    const doneDate = capture?.offline && input.doneDate > today ? today : input.doneDate;
    if (doneDate > today) throw badRequest("La fecha en que se realizó no puede ser futura");

    const task = db.tx(() => {
        const current = loadTask(scope, taskId);
        if (!scope.isAdmin && current.assignee_id !== user.id) throw new HttpError(403, "Esta tarea está asignada a otra persona");
        if (current.incident_status === "cancelada") throw badRequest("La incidencia fue cancelada");
        if (current.status === "en_revision") throw new HttpError(409, IN_REVIEW);
        if (current.status === "realizada" && !scope.isAdmin) throw new HttpError(409, "Esta tarea ya estaba registrada como realizada");
        const subjects = setTaskSubjects(current.id, current.area_id, input.subjectNames).join(", ");
        db.run(
            "UPDATE tasks SET status = 'realizada', subjects = ?, done_date = ?, notes = ?, completed_by = ?, completed_at = ? WHERE id = ?",
            subjects, doneDate, input.notes, user.id, nowIso(), current.id,
        );
        recomputeStatus(current.incident_id);
        logEvent(current.incident_id, user.id, `Registró el seguimiento de una tarea (${subjects.slice(0, 80)})${offlineNote(capture)}`);
        return current;
    });

    if (!scope.isAdmin) {
        notifyAreaAdmins(task.area_id, {
            kind: "task-done",
            title: `${user.name} atendió una tarea de la incidencia ${folioLabel(task.code, task.folio)}`,
            body: task.topic.slice(0, 180) + (capture?.offline ? `\n${captureText(capture)}.` : ""),
            link: areaLink(`/incidencias/${task.incident_id}`, task.area_id),
        });
    }
    return task;
}
