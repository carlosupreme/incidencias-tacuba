import { db } from "./db/database.ts";
import { badRequest, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { areaLink, folioLabel, isInArea, type AreaScope } from "./scope.ts";
import { emitToAll } from "./sse.ts";
import { plain } from "./text.ts";
import { localDate, nowIso } from "./time.ts";

export type Priority = "alta" | "media" | "baja";

export interface IncidentInput {
    description: string;
    reportedAt: string;
    correctChat: boolean | null;
    reporter: string;
    categoryId: number | null;
    priority: Priority;
    chatIds: number[];
    clientIds: number[];
    departmentIds: number[];
    notes?: string;
    position?: string;
    person?: string;
}

export interface TaskInput {
    actionTypeId: number;
    topic: string;
    assigneeId: number;
    dueDate: string | null;
}

const LINKS = {
    chats: { table: "incident_chats", column: "chat_id", source: "chats" },
    clients: { table: "incident_clients", column: "client_id", source: "clients" },
    departments: { table: "incident_departments", column: "department_id", source: "departments" },
} as const;

const placeholders = (items: unknown[]) => items.map(() => "?").join(",");

export function logEvent(incidentId: number, userId: number | null, detail: string) {
    db.run("INSERT INTO events (incident_id, user_id, detail, created_at) VALUES (?, ?, ?, ?)", incidentId, userId, detail, nowIso());
}

function setLinks(incidentId: number, kind: keyof typeof LINKS, ids: number[]) {
    const { table, column } = LINKS[kind];
    db.run(`DELETE FROM ${table} WHERE incident_id = ?`, incidentId);
    for (const id of new Set(ids)) db.run(`INSERT INTO ${table} (incident_id, ${column}) VALUES (?, ?)`, incidentId, id);
}

export function addChat(incidentId: number, chatId: number) {
    db.run("INSERT OR IGNORE INTO incident_chats (incident_id, chat_id) VALUES (?, ?)", incidentId, chatId);
}

const searchText = (code: string, folio: number, input: Pick<IncidentInput, "description" | "reporter">) =>
    plain(`${folioLabel(code, folio)} ${folio} ${input.description} ${input.reporter}`);

const areaCode = (areaId: number) => db.get<{ code: string }>("SELECT code FROM areas WHERE id = ?", areaId)!.code;

/** Un id del cliente nunca puede apuntar al catálogo de otra área. */
function assertAreaRefs(areaId: number, input: Pick<IncidentInput, "categoryId" | "chatIds" | "departmentIds">) {
    if (input.categoryId && !db.get("SELECT 1 FROM categories WHERE id = ? AND area_id = ?", input.categoryId, areaId)) {
        throw badRequest("La categoría no pertenece a esta área");
    }
    for (const id of input.departmentIds) {
        if (!db.get("SELECT 1 FROM departments WHERE id = ? AND area_id = ?", id, areaId)) throw badRequest("El departamento no pertenece a esta área");
    }
    for (const id of input.chatIds) {
        if (!db.get("SELECT 1 FROM chats WHERE id = ? AND area_id = ?", id, areaId)) throw badRequest("El grupo no pertenece a esta área");
    }
}

/**
 * Crea la incidencia con el siguiente folio de su área.
 *
 * El folio se calcula dentro de la misma transacción que inserta y la base es
 * síncrona, así que dos aprobaciones simultáneas no pueden obtener el mismo
 * número; el índice UNIQUE (área, folio) queda como segunda barrera.
 */
export function createIncident(
    input: IncidentInput,
    userId: number | null,
    source: "whatsapp" | "manual" | "excel",
    areaId: number,
    forcedFolio?: number,
): { id: number; folio: number; folioLabel: string } {
    return db.tx(() => {
        assertAreaRefs(areaId, input);
        const code = areaCode(areaId);
        const folio = forcedFolio ?? db.get<{ next: number }>("SELECT COALESCE(MAX(folio), 0) + 1 AS next FROM incidents WHERE area_id = ?", areaId)!.next;
        const now = nowIso();
        const id = db.run(
            `INSERT INTO incidents (area_id, folio, description, reported_at, correct_chat, reporter, category_id, priority, source,
                                    position, person, notes, search, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            areaId,
            folio,
            input.description,
            input.reportedAt,
            input.correctChat,
            input.reporter || "N/A",
            input.categoryId,
            input.priority,
            source,
            input.position ?? "",
            input.person ?? "",
            input.notes ?? "",
            searchText(code, folio, input),
            userId,
            now,
            now,
        ).id;
        setLinks(id, "chats", input.chatIds);
        setLinks(id, "clients", input.clientIds);
        setLinks(id, "departments", input.departmentIds);
        return { id, folio, folioLabel: folioLabel(code, folio) };
    });
}

export function updateIncident(scope: AreaScope, id: number, input: IncidentInput, userId: number) {
    db.tx(() => {
        const current = db.get<{ folio: number; area_id: number }>(`SELECT i.folio, i.area_id FROM incidents i WHERE i.id = ? AND ${scope.on("i")}`, id);
        if (!current) throw notFound("Incidencia");
        assertAreaRefs(current.area_id, input);
        db.run(
            `UPDATE incidents SET description = ?, reported_at = ?, correct_chat = ?, reporter = ?, category_id = ?,
                                  priority = ?, notes = ?, search = ?, updated_at = ? WHERE id = ?`,
            input.description,
            input.reportedAt,
            input.correctChat,
            input.reporter || "N/A",
            input.categoryId,
            input.priority,
            input.notes ?? "",
            searchText(areaCode(current.area_id), current.folio, input),
            nowIso(),
            id,
        );
        setLinks(id, "chats", input.chatIds);
        setLinks(id, "clients", input.clientIds);
        setLinks(id, "departments", input.departmentIds);
        logEvent(id, userId, "Editó los datos de la incidencia");
    });
}

/** Atendida = tiene tareas y todas están realizadas. Una cancelada no cambia sola. */
export function recomputeStatus(incidentId: number) {
    const row = db.get<{ status: string; total: number; pending: number }>(
        `SELECT i.status, COUNT(t.id) AS total, COALESCE(SUM(t.status != 'realizada'), 0) AS pending
         FROM incidents i LEFT JOIN tasks t ON t.incident_id = i.id WHERE i.id = ?`,
        incidentId,
    );
    if (!row || row.status === "cancelada") return;
    const status = row.total > 0 && row.pending === 0 ? "atendida" : "abierta";
    if (status !== row.status) db.run("UPDATE incidents SET status = ?, updated_at = ? WHERE id = ?", status, nowIso(), incidentId);
}

export function assertTaskRefs(areaId: number, input: Pick<TaskInput, "actionTypeId" | "assigneeId">) {
    if (!db.get("SELECT 1 FROM action_types WHERE id = ? AND area_id = ?", input.actionTypeId, areaId)) throw badRequest("El tipo de acción no pertenece a esta área");
    if (!isInArea(input.assigneeId, areaId)) throw badRequest("El responsable no pertenece a esta área o está inactivo");
}

export function createTask(incidentId: number, input: TaskInput, userId: number | null, announce = true): number {
    return db.tx(() => {
        const incident = db.get<{ folio: number; area_id: number; code: string }>(
            "SELECT i.folio, i.area_id, a.code FROM incidents i JOIN areas a ON a.id = i.area_id WHERE i.id = ?",
            incidentId,
        );
        if (!incident) throw notFound("Incidencia");
        assertTaskRefs(incident.area_id, input);
        const id = db.run(
            `INSERT INTO tasks (area_id, incident_id, action_type_id, topic, assignee_id, due_date, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            incident.area_id,
            incidentId,
            input.actionTypeId,
            input.topic,
            input.assigneeId,
            input.dueDate,
            userId,
            nowIso(),
        ).id;
        recomputeStatus(incidentId);
        if (announce) {
            const assignee = db.get<{ name: string }>("SELECT name FROM users WHERE id = ?", input.assigneeId)!;
            logEvent(incidentId, userId, `Asignó una tarea a ${assignee.name}`);
            if (input.assigneeId !== userId) {
                notify(input.assigneeId, {
                    kind: "task-assigned",
                    title: `Nueva tarea en la incidencia ${folioLabel(incident.code, incident.folio)}`,
                    body: input.topic.slice(0, 180),
                    link: areaLink(`/tareas?tarea=${id}`, incident.area_id),
                });
            }
        }
        return id;
    });
}

// --- Lectura ---

interface IncidentRow {
    id: number;
    area_id: number;
    area_name: string;
    area_code: string;
    folio: number;
    description: string;
    reported_at: string;
    correct_chat: number | null;
    reporter: string;
    category_id: number | null;
    category_name: string | null;
    priority: Priority;
    status: string;
    source: string;
    position: string;
    person: string;
    notes: string;
    created_at: string;
    tasks_total: number;
    tasks_done: number;
    tasks_overdue: number;
    tasks_review: number;
    media_count: number;
}

const INCIDENT_SELECT = `
    SELECT i.id, i.area_id, ar.name AS area_name, ar.code AS area_code, i.folio, i.description, i.reported_at, i.correct_chat,
           i.reporter, i.category_id, c.name AS category_name, i.priority, i.status, i.source, i.position, i.person, i.notes, i.created_at,
           (SELECT COUNT(*) FROM tasks t WHERE t.incident_id = i.id) AS tasks_total,
           (SELECT COUNT(*) FROM tasks t WHERE t.incident_id = i.id AND t.status = 'realizada') AS tasks_done,
           (SELECT COUNT(*) FROM tasks t WHERE t.incident_id = i.id AND t.status = 'pendiente' AND t.due_date < :today) AS tasks_overdue,
           (SELECT COUNT(*) FROM tasks t WHERE t.incident_id = i.id AND t.status = 'en_revision') AS tasks_review,
           (SELECT COUNT(*) FROM messages m JOIN reports r ON r.id = m.report_id
             WHERE r.incident_id = i.id AND m.media_path IS NOT NULL) AS media_count
    FROM incidents i JOIN areas ar ON ar.id = i.area_id LEFT JOIN categories c ON c.id = i.category_id`;

type Named = { id: number; name: string };

function linksFor(ids: number[], kind: keyof typeof LINKS): Map<number, Named[]> {
    const result = new Map<number, Named[]>();
    if (ids.length === 0) return result;
    const { table, column, source } = LINKS[kind];
    const rows = db.all<{ incident_id: number; id: number; name: string }>(
        `SELECT l.incident_id, s.id, s.name FROM ${table} l JOIN ${source} s ON s.id = l.${column}
         WHERE l.incident_id IN (${placeholders(ids)}) ORDER BY s.name`,
        ...ids,
    );
    for (const row of rows) {
        const list = result.get(row.incident_id) ?? [];
        list.push({ id: row.id, name: row.name });
        result.set(row.incident_id, list);
    }
    return result;
}

function serializeIncidents(rows: IncidentRow[]) {
    const ids = rows.map((row) => row.id);
    const chats = linksFor(ids, "chats");
    const clients = linksFor(ids, "clients");
    const departments = linksFor(ids, "departments");
    return rows.map((row) => ({
        id: row.id,
        area: { id: row.area_id, name: row.area_name, code: row.area_code },
        folio: row.folio,
        folioLabel: folioLabel(row.area_code, row.folio),
        description: row.description,
        reportedAt: row.reported_at,
        correctChat: row.correct_chat === null ? null : Boolean(row.correct_chat),
        reporter: row.reporter,
        category: row.category_id ? { id: row.category_id, name: row.category_name ?? "" } : null,
        priority: row.priority,
        status: row.status,
        source: row.source,
        position: row.position,
        person: row.person,
        notes: row.notes,
        createdAt: row.created_at,
        chats: chats.get(row.id) ?? [],
        clients: clients.get(row.id) ?? [],
        departments: departments.get(row.id) ?? [],
        tasksTotal: row.tasks_total,
        tasksDone: row.tasks_done,
        tasksOverdue: row.tasks_overdue,
        tasksInReview: row.tasks_review,
        mediaCount: row.media_count,
    }));
}

export interface IncidentFilters {
    search?: string;
    status?: string;
    priority?: string;
    clientId?: number;
    departmentId?: number;
    categoryId?: number;
    chatId?: number;
    /** Varios a la vez: el asistente resuelve un nombre a todas sus variantes. */
    clientIds?: number[];
    departmentIds?: number[];
    categoryIds?: number[];
    chatIds?: number[];
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
}

export function listIncidents(scope: AreaScope, filters: IncidentFilters) {
    const where: string[] = [scope.incidents("i")];
    const params: Record<string, string | number> = {};
    if (filters.search?.trim()) {
        // Cada palabra debe aparecer; se busca en la forma sin acentos.
        plain(filters.search).split(/\s+/).filter(Boolean).slice(0, 6).forEach((word, index) => {
            where.push(`i.search LIKE :w${index} ESCAPE '\\'`);
            params[`w${index}`] = `%${word.replace(/[\\%_]/g, "\\$&")}%`;
        });
    }
    if (filters.status === "sin-tareas") where.push("i.status = 'abierta' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.incident_id = i.id)");
    else if (filters.status) { where.push("i.status = :status"); params.status = filters.status; }
    if (filters.priority) { where.push("i.priority = :priority"); params.priority = filters.priority; }
    if (filters.categoryId) { where.push("i.category_id = :categoryId"); params.categoryId = filters.categoryId; }
    if (filters.clientId) { where.push("EXISTS (SELECT 1 FROM incident_clients l WHERE l.incident_id = i.id AND l.client_id = :clientId)"); params.clientId = filters.clientId; }
    if (filters.departmentId) { where.push("EXISTS (SELECT 1 FROM incident_departments l WHERE l.incident_id = i.id AND l.department_id = :departmentId)"); params.departmentId = filters.departmentId; }
    if (filters.chatId) { where.push("EXISTS (SELECT 1 FROM incident_chats l WHERE l.incident_id = i.id AND l.chat_id = :chatId)"); params.chatId = filters.chatId; }
    const ints = (ids: number[]) => ids.map((id) => Math.trunc(Number(id))).filter(Number.isFinite).join(",") || "0";
    if (filters.clientIds) where.push(`EXISTS (SELECT 1 FROM incident_clients l WHERE l.incident_id = i.id AND l.client_id IN (${ints(filters.clientIds)}))`);
    if (filters.departmentIds) where.push(`EXISTS (SELECT 1 FROM incident_departments l WHERE l.incident_id = i.id AND l.department_id IN (${ints(filters.departmentIds)}))`);
    if (filters.categoryIds) where.push(`i.category_id IN (${ints(filters.categoryIds)})`);
    if (filters.chatIds) where.push(`EXISTS (SELECT 1 FROM incident_chats l WHERE l.incident_id = i.id AND l.chat_id IN (${ints(filters.chatIds)}))`);
    if (filters.from) { where.push("i.reported_at >= :from"); params.from = filters.from; }
    if (filters.to) { where.push("i.reported_at < :to"); params.to = filters.to; }

    const clause = `WHERE ${where.join(" AND ")}`;
    const pageSize = Math.min(Math.max(filters.pageSize ?? 50, 1), 200);
    const page = Math.max(filters.page ?? 1, 1);

    const total = (db.raw.prepare(`SELECT COUNT(*) AS total FROM incidents i ${clause}`).get(params) as { total: number }).total;
    const rows = db.raw
        .prepare(`${INCIDENT_SELECT} ${clause} ORDER BY i.reported_at DESC, i.id DESC LIMIT :limit OFFSET :offset`)
        .all({ ...params, today: localDate(), limit: pageSize, offset: (page - 1) * pageSize }) as unknown as IncidentRow[];
    return { total, page, pageSize, items: serializeIncidents(rows) };
}

export interface TaskRow {
    id: number;
    area_id: number;
    area_name: string;
    area_code: string;
    incident_id: number;
    folio: number;
    incident_description: string;
    incident_priority: Priority;
    incident_status: string;
    reported_at: string;
    action_type_id: number;
    action_type_name: string;
    topic: string;
    assignee_id: number;
    assignee_name: string;
    due_date: string | null;
    status: string;
    subjects: string;
    done_date: string | null;
    notes: string;
    completed_at: string | null;
    created_at: string;
}

export const TASK_SELECT = `
    SELECT t.id, t.area_id, ar.name AS area_name, ar.code AS area_code, t.incident_id, i.folio,
           i.description AS incident_description, i.priority AS incident_priority,
           i.status AS incident_status, i.reported_at, t.action_type_id, a.name AS action_type_name, t.topic,
           t.assignee_id, u.name AS assignee_name, t.due_date, t.status, t.subjects, t.done_date, t.notes,
           t.completed_at, t.created_at
    FROM tasks t JOIN incidents i ON i.id = t.incident_id JOIN areas ar ON ar.id = t.area_id
    JOIN action_types a ON a.id = t.action_type_id JOIN users u ON u.id = t.assignee_id`;

interface RequestSummary {
    task_id: number;
    id: number;
    kind: "appeal" | "correction";
    field: string | null;
    reason: string;
    status: string;
    requested_by: number;
    resolution_note: string;
    resolved_at: string | null;
    created_at: string;
}

/** Tareas para la API. `viewerId` decide qué botones de apelación le quedan a quien mira. */
export function serializeTasks(rows: TaskRow[], viewerId?: number) {
    const today = localDate();
    const clients = linksFor([...new Set(rows.map((row) => row.incident_id))], "clients");
    const ids = rows.map((row) => row.id);
    const subjectNames = new Map<number, string[]>();
    if (ids.length) {
        for (const link of db.all<{ task_id: number; name: string }>(
            `SELECT ts.task_id, s.name FROM task_subjects ts JOIN action_subjects s ON s.id = ts.subject_id WHERE ts.task_id IN (${placeholders(ids)}) ORDER BY s.name`,
            ...ids,
        )) subjectNames.set(link.task_id, [...(subjectNames.get(link.task_id) ?? []), link.name]);
    }
    const requests = ids.length
        ? db.all<RequestSummary>(
            `SELECT task_id, id, kind, field, reason, status, requested_by, resolution_note, resolved_at, created_at
             FROM task_requests WHERE task_id IN (${placeholders(ids)}) ORDER BY id`,
            ...ids,
        )
        : [];

    return rows.map((row) => {
        const own = requests.filter((request) => request.task_id === row.id);
        const open = own.find((request) => request.status === "pending");
        const last = own.filter((request) => request.status !== "pending").at(-1);
        const mine = own.filter((request) => request.requested_by === viewerId);
        return {
            id: row.id,
            area: { id: row.area_id, name: row.area_name, code: row.area_code },
            incidentId: row.incident_id,
            folio: row.folio,
            folioLabel: folioLabel(row.area_code, row.folio),
            incidentDescription: row.incident_description,
            incidentPriority: row.incident_priority,
            incidentStatus: row.incident_status,
            reportedAt: row.reported_at,
            clients: clients.get(row.incident_id) ?? [],
            actionType: { id: row.action_type_id, name: row.action_type_name },
            topic: row.topic,
            assignee: { id: row.assignee_id, name: row.assignee_name },
            dueDate: row.due_date,
            status: row.status,
            overdue: row.status === "pendiente" && row.due_date !== null && row.due_date < today,
            subjects: row.subjects,
            subjectNames: subjectNames.get(row.id) ?? [],
            doneDate: row.done_date,
            notes: row.notes,
            completedAt: row.completed_at,
            createdAt: row.created_at,
            openRequest: open ? { id: open.id, kind: open.kind, field: open.field, reason: open.reason, createdAt: open.created_at } : null,
            lastRequest: last ? { kind: last.kind, field: last.field, status: last.status, note: last.resolution_note, resolvedAt: last.resolved_at } : null,
            // Una apelación por persona; una corrección rechazada no se repite sobre el mismo campo.
            canAppeal: !mine.some((request) => request.kind === "appeal"),
            rejectedFields: mine.filter((request) => request.kind === "correction" && request.status === "rejected").map((request) => request.field),
        };
    });
}

export function getIncident(scope: AreaScope, id: number) {
    const row = db.raw.prepare(`${INCIDENT_SELECT} WHERE i.id = :id AND ${scope.incidents("i")}`).get({ id, today: localDate() }) as unknown as IncidentRow | undefined;
    if (!row) throw notFound("Incidencia");
    const [incident] = serializeIncidents([row]);

    const tasks = serializeTasks(db.all<TaskRow>(`${TASK_SELECT} WHERE t.incident_id = ? ORDER BY t.id`, id), scope.user.id);
    const reports = db.all<{ id: number; status: string; chat_name: string; sender_name: string; first_at: string }>(
        `SELECT r.id, r.status, c.name AS chat_name, r.sender_name, r.first_at
         FROM reports r JOIN chats c ON c.id = r.chat_id WHERE r.incident_id = ? ORDER BY r.first_at`,
        id,
    );
    const messages = db.all<MessageRow>(
        `SELECT m.* FROM messages m JOIN reports r ON r.id = m.report_id WHERE r.incident_id = ? ORDER BY m.sent_at, m.id`,
        id,
    );
    const events = db.all<{ id: number; detail: string; created_at: string; user_name: string | null }>(
        `SELECT e.id, e.detail, e.created_at, u.name AS user_name
         FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.incident_id = ? ORDER BY e.id`,
        id,
    );

    return {
        ...incident!,
        tasks,
        reports: reports.map((report) => ({
            id: report.id,
            status: report.status,
            chatName: report.chat_name,
            senderName: report.sender_name,
            firstAt: report.first_at,
            messages: messages.filter((message) => message.report_id === report.id).map(serializeMessage),
        })),
        events: events.map((event) => ({ id: event.id, detail: event.detail, createdAt: event.created_at, userName: event.user_name })),
    };
}

export interface MessageRow {
    id: number;
    report_id: number;
    kind: string;
    text: string;
    sent_at: string;
    quoted_wa_id: string | null;
    media_path: string | null;
    media_mime: string | null;
    media_name: string | null;
    media_sha256: string | null;
    sender_jid: string;
    sender_name: string;
}

export function serializeMessage(message: MessageRow) {
    return {
        id: message.id,
        kind: message.kind,
        text: message.text,
        sentAt: message.sent_at,
        isReply: message.quoted_wa_id !== null,
        hasMedia: message.media_path !== null,
        mime: message.media_mime,
        fileName: message.media_name,
        senderName: message.sender_name,
    };
}

export const announceChange = () => {
    emitToAll("incidents");
    emitToAll("tasks");
    emitToAll("requests");
};
