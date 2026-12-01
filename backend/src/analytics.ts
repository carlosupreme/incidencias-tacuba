import { db } from "./db/database.ts";
import type { AreaScope } from "./scope.ts";
import { addDays, localToIso } from "./time.ts";

/**
 * Las cuentas de la bitácora, siempre dentro de un scope. Las usan la pantalla
 * de indicadores y las herramientas del asistente, para que ambos digan lo mismo.
 */
export type Range = [string, string];

export const isoRange = (from: string, to: string): Range => [localToIso(from), localToIso(addDays(to, 1))];

/** Acota cualquier cuenta a ciertos clientes, categorías, departamentos, grupos o prioridad. */
export interface AnalyticsFilter {
    clientIds?: number[];
    categoryIds?: number[];
    departmentIds?: number[];
    chatIds?: number[];
    priority?: "alta" | "media" | "baja";
}

const ints = (ids: number[]) => ids.map((id) => Math.trunc(Number(id))).filter(Number.isFinite).join(",") || "0";

function filterSql(filter?: AnalyticsFilter): string {
    if (!filter) return "";
    const parts: string[] = [];
    if (filter.clientIds) parts.push(`EXISTS (SELECT 1 FROM incident_clients fx WHERE fx.incident_id = i.id AND fx.client_id IN (${ints(filter.clientIds)}))`);
    if (filter.departmentIds) parts.push(`EXISTS (SELECT 1 FROM incident_departments fx WHERE fx.incident_id = i.id AND fx.department_id IN (${ints(filter.departmentIds)}))`);
    if (filter.chatIds) parts.push(`EXISTS (SELECT 1 FROM incident_chats fx WHERE fx.incident_id = i.id AND fx.chat_id IN (${ints(filter.chatIds)}))`);
    if (filter.categoryIds) parts.push(`i.category_id IN (${ints(filter.categoryIds)})`);
    if (filter.priority && ["alta", "media", "baja"].includes(filter.priority)) parts.push(`i.priority = '${filter.priority}'`);
    return parts.map((part) => ` AND ${part}`).join("");
}

const incidentsIn = (scope: AreaScope, filter?: AnalyticsFilter) =>
    `${scope.incidents("i")} AND i.status != 'cancelada' AND i.reported_at >= ? AND i.reported_at < ?${filterSql(filter)}`;
const tasksIn = (scope: AreaScope, filter?: AnalyticsFilter) =>
    `${scope.tasks("t")} AND i.status != 'cancelada' AND i.reported_at >= ? AND i.reported_at < ?${filterSql(filter)}`;

export function periodSummary(scope: AreaScope, range: Range, today: string, filter?: AnalyticsFilter) {
    const incidents = db.get<Record<string, number>>(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(i.status = 'atendida'), 0) AS attended,
                COALESCE(SUM(i.status = 'abierta'), 0) AS open,
                COALESCE(SUM(i.status = 'abierta' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.incident_id = i.id)), 0) AS withoutTasks,
                COALESCE(SUM(i.correct_chat = 0), 0) AS wrongChat,
                COALESCE(SUM(i.reporter = 'N/A'), 0) AS unidentified
         FROM incidents i WHERE ${incidentsIn(scope, filter)}`,
        ...range,
    )!;
    const tasks = db.get<Record<string, number | null>>(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(t.status = 'realizada'), 0) AS done,
                COALESCE(SUM(t.status != 'realizada'), 0) AS pending,
                COALESCE(SUM(t.status = 'en_revision'), 0) AS inReview,
                COALESCE(SUM(t.status = 'pendiente' AND t.due_date < ?), 0) AS overdue,
                ROUND(AVG(CASE WHEN t.status = 'realizada' AND t.done_date IS NOT NULL
                               THEN MAX(julianday(t.done_date) - julianday(date(i.reported_at, 'localtime')), 0) END), 1) AS avgDays
         FROM tasks t JOIN incidents i ON i.id = t.incident_id WHERE ${tasksIn(scope, filter)}`,
        today,
        ...range,
    )!;
    return { incidents, tasks };
}

export type Count = { name: string; total: number };

export const DIMENSIONS = {
    cliente: { label: "s.name", join: "JOIN incident_clients l ON l.incident_id = i.id JOIN clients s ON s.id = l.client_id" },
    categoria: { label: "COALESCE(c.name, 'Sin categoría')", join: "LEFT JOIN categories c ON c.id = i.category_id" },
    departamento: { label: "s.name", join: "JOIN incident_departments l ON l.incident_id = i.id JOIN departments s ON s.id = l.department_id" },
    grupo: { label: "s.name", join: "JOIN incident_chats l ON l.incident_id = i.id JOIN chats s ON s.id = l.chat_id" },
    reportero: { label: "i.reporter", join: "" },
    prioridad: { label: "i.priority", join: "" },
    area: { label: "ar.name", join: "JOIN areas ar ON ar.id = i.area_id" },
} as const;

export type Dimension = keyof typeof DIMENSIONS;

export function groupedCounts(scope: AreaScope, dimension: Dimension, range: Range, filter?: AnalyticsFilter): Count[] {
    const { label, join } = DIMENSIONS[dimension];
    return db.all<Count>(
        `SELECT ${label} AS name, COUNT(DISTINCT i.id) AS total FROM incidents i ${join}
         WHERE ${incidentsIn(scope, filter)} GROUP BY name ORDER BY total DESC, name`,
        ...range,
    );
}

/** Un desglose con su valor del periodo anterior; incluye lo que antes había y ya no. */
export function comparedCounts(scope: AreaScope, dimension: Dimension, range: Range, previous: Range) {
    const before = new Map(groupedCounts(scope, dimension, previous).map((row) => [row.name, row.total]));
    const rows = groupedCounts(scope, dimension, range).map((row) => ({ name: row.name, total: row.total, previous: before.get(row.name) ?? 0 }));
    const present = new Set(rows.map((row) => row.name));
    for (const [name, total] of before) if (!present.has(name)) rows.push({ name, total: 0, previous: total });
    return rows;
}

export const dailyCounts = (scope: AreaScope, range: Range, filter?: AnalyticsFilter) =>
    db.all<{ day: string; total: number }>(
        `SELECT date(i.reported_at, 'localtime') AS day, COUNT(*) AS total FROM incidents i WHERE ${incidentsIn(scope, filter)} GROUP BY day ORDER BY day`,
        ...range,
    );

export const actionTypeCounts = (scope: AreaScope, range: Range) =>
    db.all<Count>(
        `SELECT a.name, COUNT(*) AS total FROM tasks t JOIN incidents i ON i.id = t.incident_id
         JOIN action_types a ON a.id = t.action_type_id WHERE ${tasksIn(scope)} GROUP BY a.name ORDER BY total DESC`,
        ...range,
    );

export const assigneeCounts = (scope: AreaScope, range: Range, today: string, filter?: AnalyticsFilter) =>
    db.all<{ name: string; total: number; done: number; pending: number; inReview: number; overdue: number }>(
        `SELECT u.name, COUNT(*) AS total,
                COALESCE(SUM(t.status = 'realizada'), 0) AS done,
                COALESCE(SUM(t.status != 'realizada'), 0) AS pending,
                COALESCE(SUM(t.status = 'en_revision'), 0) AS inReview,
                COALESCE(SUM(t.status = 'pendiente' AND t.due_date < ?), 0) AS overdue
         FROM tasks t JOIN incidents i ON i.id = t.incident_id JOIN users u ON u.id = t.assignee_id
         WHERE ${tasksIn(scope, filter)} GROUP BY u.id ORDER BY total DESC`,
        today,
        ...range,
    );

/** Lo que sigue sin atenderse hoy, sin importar el periodo. */
export const overdueNow = (scope: AreaScope, today: string) =>
    db.all<Count>(
        `SELECT u.name, COUNT(*) AS total FROM tasks t JOIN incidents i ON i.id = t.incident_id JOIN users u ON u.id = t.assignee_id
         WHERE ${scope.tasks("t")} AND t.status = 'pendiente' AND t.due_date < ? AND i.status != 'cancelada'
         GROUP BY u.id ORDER BY total DESC`,
        today,
    );

export function monthlyHistory(scope: AreaScope, monthKeys: string[]) {
    const from = localToIso(`${monthKeys[0]}-01`);
    const incidents = new Map(
        db.all<{ month: string; total: number; attended: number }>(
            `SELECT strftime('%Y-%m', i.reported_at, 'localtime') AS month, COUNT(*) AS total, COALESCE(SUM(i.status = 'atendida'), 0) AS attended
             FROM incidents i WHERE ${scope.incidents("i")} AND i.status != 'cancelada' AND i.reported_at >= ? GROUP BY month`,
            from,
        ).map((row) => [row.month, row]),
    );
    const tasks = new Map(
        db.all<{ month: string; total: number; done: number }>(
            `SELECT strftime('%Y-%m', i.reported_at, 'localtime') AS month, COUNT(*) AS total, COALESCE(SUM(t.status = 'realizada'), 0) AS done
             FROM tasks t JOIN incidents i ON i.id = t.incident_id
             WHERE ${scope.tasks("t")} AND i.status != 'cancelada' AND i.reported_at >= ? GROUP BY month`,
            from,
        ).map((row) => [row.month, row]),
    );
    return monthKeys.map((key) => ({
        month: key,
        total: incidents.get(key)?.total ?? 0,
        attended: incidents.get(key)?.attended ?? 0,
        tasks: tasks.get(key)?.total ?? 0,
        tasksDone: tasks.get(key)?.done ?? 0,
    }));
}

// --- Medidas para gráficas y tablas del asistente ---

export type Measure = "incidencias" | "tareas" | "realizadas" | "pendientes" | "atrasadas";

const TASK_DIMENSIONS = {
    ...DIMENSIONS,
    responsable: { label: "ux.name", join: "JOIN users ux ON ux.id = t.assignee_id" },
    accion: { label: "ax.name", join: "JOIN action_types ax ON ax.id = t.action_type_id" },
} as const;

export type AnyDimension = keyof typeof TASK_DIMENSIONS;

function taskCondition(measure: Exclude<Measure, "incidencias">, today: string): { sql: string; params: string[] } {
    switch (measure) {
        case "realizadas": return { sql: " AND t.status = 'realizada'", params: [] };
        case "pendientes": return { sql: " AND t.status != 'realizada'", params: [] };
        // Una tarea en apelación tiene el plazo en pausa: no cuenta como atrasada.
        case "atrasadas": return { sql: " AND t.status = 'pendiente' AND t.due_date < ?", params: [today] };
        default: return { sql: "", params: [] };
    }
}

/** Cuenta una medida por dimensión. Responsable y acción sólo existen para tareas. */
export function measureCounts(scope: AreaScope, dimension: AnyDimension, measure: Measure, range: Range, today: string, filter?: AnalyticsFilter): Count[] {
    if (measure === "incidencias" && dimension !== "responsable" && dimension !== "accion") return groupedCounts(scope, dimension, range, filter);
    const { label, join } = TASK_DIMENSIONS[dimension];
    const condition = taskCondition(measure === "incidencias" ? "tareas" : measure, today);
    return db.all<Count>(
        `SELECT ${label} AS name, COUNT(DISTINCT t.id) AS total FROM tasks t JOIN incidents i ON i.id = t.incident_id ${join}
         WHERE ${tasksIn(scope, filter)}${condition.sql} GROUP BY name ORDER BY total DESC, name`,
        ...range,
        ...condition.params,
    );
}

/** Serie por día. Las realizadas se fechan cuando se atendieron; lo demás, cuando se reportó. */
export function dailyMeasure(scope: AreaScope, measure: Measure, from: string, to: string, today: string, filter?: AnalyticsFilter) {
    const range = isoRange(from, to);
    if (measure === "incidencias") return dailyCounts(scope, range, filter);
    if (measure === "realizadas") {
        return db.all<{ day: string; total: number }>(
            `SELECT t.done_date AS day, COUNT(*) AS total FROM tasks t JOIN incidents i ON i.id = t.incident_id
             WHERE ${scope.tasks("t")} AND i.status != 'cancelada' AND t.status = 'realizada' AND t.done_date >= ? AND t.done_date <= ?${filterSql(filter)}
             GROUP BY day ORDER BY day`,
            from,
            to,
        );
    }
    const condition = taskCondition(measure, today);
    return db.all<{ day: string; total: number }>(
        `SELECT date(i.reported_at, 'localtime') AS day, COUNT(*) AS total FROM tasks t JOIN incidents i ON i.id = t.incident_id
         WHERE ${tasksIn(scope, filter)}${condition.sql} GROUP BY day ORDER BY day`,
        ...range,
        ...condition.params,
    );
}

export interface Profile {
    name: string;
    incidents: number;
    attended: number;
    open: number;
    high: number;
    tasks: number;
    done: number;
    overdue: number;
}

/** Las mismas medidas sumadas en una sola fila, sin contar dos veces una incidencia. */
export function aggregateProfile(scope: AreaScope, name: string, range: Range, today: string, filter?: AnalyticsFilter): Profile {
    const row = db.get<Omit<Profile, "name">>(
        `SELECT COUNT(DISTINCT i.id) AS incidents,
                COUNT(DISTINCT CASE WHEN i.status = 'atendida' THEN i.id END) AS attended,
                COUNT(DISTINCT CASE WHEN i.status = 'abierta' THEN i.id END) AS open,
                COUNT(DISTINCT CASE WHEN i.priority = 'alta' THEN i.id END) AS high,
                COUNT(DISTINCT t.id) AS tasks,
                COUNT(DISTINCT CASE WHEN t.status = 'realizada' THEN t.id END) AS done,
                COUNT(DISTINCT CASE WHEN t.status = 'pendiente' AND t.due_date < ? THEN t.id END) AS overdue
         FROM incidents i LEFT JOIN tasks t ON t.incident_id = i.id AND ${scope.tasks("t")}
         WHERE ${incidentsIn(scope, filter)}`,
        today,
        ...range,
    )!;
    return { name, ...row };
}

/** Varias medidas por cada valor de una dimensión: para comparar clientes, personas o áreas lado a lado. */
export function dimensionProfiles(scope: AreaScope, dimension: AnyDimension, range: Range, today: string, filter?: AnalyticsFilter): Profile[] {
    const { label, join } = TASK_DIMENSIONS[dimension];
    const taskBased = dimension === "responsable" || dimension === "accion";
    const tasksJoin = `${taskBased ? "JOIN" : "LEFT JOIN"} tasks t ON t.incident_id = i.id AND ${scope.tasks("t")}`;
    return db.all<Profile>(
        `SELECT ${label} AS name,
                COUNT(DISTINCT i.id) AS incidents,
                COUNT(DISTINCT CASE WHEN i.status = 'atendida' THEN i.id END) AS attended,
                COUNT(DISTINCT CASE WHEN i.status = 'abierta' THEN i.id END) AS open,
                COUNT(DISTINCT CASE WHEN i.priority = 'alta' THEN i.id END) AS high,
                COUNT(DISTINCT t.id) AS tasks,
                COUNT(DISTINCT CASE WHEN t.status = 'realizada' THEN t.id END) AS done,
                COUNT(DISTINCT CASE WHEN t.status = 'pendiente' AND t.due_date < ? THEN t.id END) AS overdue
         FROM incidents i ${taskBased ? `${tasksJoin} ${join}` : `${join} ${tasksJoin}`}
         WHERE ${incidentsIn(scope, filter)} GROUP BY name ORDER BY incidents DESC, tasks DESC, name`,
        today,
        ...range,
    );
}
