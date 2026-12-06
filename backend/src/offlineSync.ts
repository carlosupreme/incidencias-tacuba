import { z } from "zod";
import type { SessionUser } from "./auth.ts";
import { db } from "./db/database.ts";
import { HttpError } from "./errors.ts";
import { logEvent } from "./incidents.ts";
import { notify, notifyAreaAdmins } from "./notifications.ts";
import { areaLink, folioLabel, resolveScope } from "./scope.ts";
import { type CaptureInfo, appealInput, captureText, completeInput, completeTask, correctInput } from "./taskActions.ts";
import { FIELD_LABELS, createTaskRequest } from "./taskRequests.ts";
import { nowIso } from "./time.ts";

/**
 * Sincronización de lo que el supervisor capturó sin conexión.
 *
 * El teléfono guarda cada registro con un id propio y lo manda cuando vuelve la
 * red, en lotes. Aquí:
 * - Cada id se aplica una sola vez: si la respuesta se perdió y el teléfono lo
 *   reenvía, se contesta lo mismo que la primera vez (tabla sync_ops).
 * - Si mientras no había red la tarea cambió (la reasignaron, la cancelaron, ya
 *   estaba realizada…), lo capturado no se pierde: queda en el historial de la
 *   incidencia y se avisa al administrador y al supervisor. Eso es un "conflicto".
 * - Lo que se manda con red (offline: false) se comporta igual que siempre: si
 *   no procede, se contesta el error para que la persona lo corrija.
 */

export type SyncStatus = "applied" | "conflict" | "invalid" | "other-user" | "retry";

export interface SyncResult {
    id: string;
    status: SyncStatus;
    message?: string;
}

const opSchema = z.object({
    id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/, "Identificador inválido"),
    userId: z.number().int(),
    areaId: z.number().int().positive(),
    kind: z.enum(["complete", "appeal", "correct"]),
    taskId: z.number().int().positive(),
    incidentId: z.number().int().positive().nullish(),
    recordedAt: z.string().max(40).nullish(),
    offline: z.boolean().default(true),
    payload: z.unknown(),
});
type SyncOp = z.infer<typeof opSchema>;

export const syncBatch = z.object({ ops: z.array(z.unknown()).min(1).max(50, "Son demasiados registros en un solo envío") });

const PAYLOADS = { complete: completeInput, appeal: appealInput, correct: correctInput } as const;

/** Un reloj adelantado o con meses de atraso no es confiable: se registra sin hora. */
function trustedTime(raw: string | null | undefined): string | null {
    const time = raw ? Date.parse(raw) : NaN;
    if (Number.isNaN(time)) return null;
    const now = Date.now();
    if (time > now + 10 * 60_000 || time < now - 60 * 86_400_000) return null;
    return new Date(time).toISOString();
}

function runOp(user: SessionUser, op: SyncOp, payload: any, capture: CaptureInfo) {
    const scope = resolveScope(user, op.areaId);
    if (op.kind === "complete") completeTask(scope, op.taskId, payload, capture);
    else if (op.kind === "appeal") createTaskRequest(scope, op.taskId, { kind: "appeal", reason: payload.reason }, capture);
    else createTaskRequest(scope, op.taskId, { kind: "correction", field: payload.field, reason: payload.reason }, capture);
}

/** Qué se había capturado, en palabras, para el historial y los avisos. */
function describe(op: SyncOp, payload: any): { what: string; detail: string } {
    if (op.kind === "complete") {
        const detail = `Se atendió a: ${payload.subjectNames.join(", ")}. Fecha: ${payload.doneDate}.${payload.notes ? ` Notas: ${payload.notes}` : ""}`;
        return { what: "Seguimiento", detail };
    }
    if (op.kind === "appeal") return { what: "Apelación", detail: `Motivo: ${payload.reason}` };
    return { what: `Corrección de "${FIELD_LABELS[payload.field as keyof typeof FIELD_LABELS]}"`, detail: `Motivo: ${payload.reason}` };
}

/** Lo capturado no se aplicó porque la tarea cambió: se deja constancia y se avisa. */
function recordConflict(user: SessionUser, op: SyncOp, payload: any, capture: CaptureInfo, reason: string): number | null {
    // La incidencia se busca por la tarea; si la borraron, por la que el teléfono tenía guardada.
    const incident = db.get<{ id: number; folio: number; code: string }>(
        `SELECT i.id, i.folio, a.code FROM incidents i JOIN areas a ON a.id = i.area_id
         WHERE i.area_id = ? AND i.id = COALESCE((SELECT incident_id FROM tasks WHERE id = ?), ?)`,
        op.areaId,
        op.taskId,
        op.incidentId ?? null,
    );
    const { what, detail } = describe(op, payload);
    const when = captureText(capture).toLowerCase();
    const label = incident ? folioLabel(incident.code, incident.folio) : "una tarea";

    if (incident) logEvent(incident.id, user.id, `${what} ${when} que no se aplicó: ${reason}. ${detail}`.slice(0, 2000));

    notifyAreaAdmins(op.areaId, {
        kind: "sync-conflict",
        title: `${user.name} capturó sin conexión algo que ya no aplicaba en ${label}`,
        body: `${what}: ${reason}.\n${detail}`.slice(0, 400),
        link: incident ? areaLink(`/incidencias/${incident.id}`, op.areaId) : areaLink("/tareas", op.areaId),
    });
    notify(user.id, {
        kind: "sync-conflict",
        title: `Lo que capturaste sin conexión en ${label} no se aplicó`,
        body: `${reason}. Quedó en el historial de la incidencia y se avisó al administrador.`,
        link: incident ? areaLink(`/incidencias/${incident.id}`, op.areaId) : areaLink("/tareas", op.areaId),
    });
    return incident?.id ?? null;
}

const zodMessage = (error: z.ZodError) => error.issues[0]?.message ?? "Datos inválidos";

/** Aplica un registro y devuelve cómo quedó. Nunca lanza: el lote sigue con el siguiente. */
export function applySyncOp(user: SessionUser, raw: unknown): SyncResult {
    const id = typeof (raw as { id?: unknown })?.id === "string" ? (raw as { id: string }).id : "";
    const parsedOp = opSchema.safeParse(raw);
    if (!parsedOp.success) return { id, status: "invalid", message: zodMessage(parsedOp.error) };
    const op = parsedOp.data;

    // Con otra sesión abierta en el teléfono, lo de la cuenta anterior espera a que esa persona vuelva a entrar.
    if (op.userId !== user.id) return { id, status: "other-user" };

    const done = db.get<{ user_id: number; status: SyncStatus; message: string }>("SELECT user_id, status, message FROM sync_ops WHERE id = ?", op.id);
    if (done) return done.user_id === user.id ? { id, status: done.status, message: done.message || undefined } : { id, status: "invalid", message: "Identificador repetido" };

    const parsedPayload = PAYLOADS[op.kind].safeParse(op.payload);
    if (!parsedPayload.success) return { id, status: "invalid", message: zodMessage(parsedPayload.error) };
    const payload = parsedPayload.data;
    if (!db.get("SELECT 1 FROM areas WHERE id = ?", op.areaId)) return { id, status: "invalid", message: "El área ya no existe" };

    const capture: CaptureInfo = { offline: op.offline, recordedAt: op.offline ? trustedTime(op.recordedAt) : null };

    try {
        return db.tx(() => {
            let status: "applied" | "conflict" = "applied";
            let message = "";
            let incidentId = op.incidentId ?? null;
            try {
                // Transacción anidada: si no procede, se deshace sólo la acción.
                db.tx(() => runOp(user, op, payload, capture));
                incidentId = db.get<{ incident_id: number }>("SELECT incident_id FROM tasks WHERE id = ?", op.taskId)?.incident_id ?? incidentId;
            } catch (error) {
                if (!(error instanceof HttpError) || !op.offline) throw error;
                status = "conflict";
                message = error.message;
                incidentId = recordConflict(user, op, payload, capture, message) ?? incidentId;
            }
            db.run(
                `INSERT INTO sync_ops (id, user_id, area_id, kind, task_id, incident_id, payload, recorded_at, received_at, status, message)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                op.id, user.id, op.areaId, op.kind, op.taskId, incidentId, JSON.stringify(payload), capture.recordedAt, nowIso(), status, message,
            );
            return { id, status, message: message || undefined };
        });
    } catch (error) {
        if (error instanceof HttpError) return { id, status: "invalid", message: error.message };
        if (error instanceof z.ZodError) return { id, status: "invalid", message: zodMessage(error) };
        console.error("[sync]", error);
        return { id, status: "retry", message: "Ocurrió un error inesperado; se volverá a intentar." };
    }
}

let lastPrune = 0;

/** Lo aplicado sólo hace falta para reconocer reenvíos; los conflictos se conservan. */
export function pruneSyncOps() {
    if (Date.now() - lastPrune < 3_600_000) return;
    lastPrune = Date.now();
    db.run("DELETE FROM sync_ops WHERE status = 'applied' AND received_at < ?", new Date(Date.now() - 90 * 86_400_000).toISOString());
}
