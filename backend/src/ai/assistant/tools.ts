import { z } from "zod";
import {
    type AnalyticsFilter, actionTypeCounts, assigneeCounts, comparedCounts, dailyCounts, groupedCounts, isoRange, overdueNow, periodSummary, type Dimension, subjectRanking } from "../../analytics.ts";
import { db } from "../../db/database.ts";
import { TASK_SELECT, getIncident, listIncidents, serializeTasks, type TaskRow } from "../../incidents.ts";
import { areaLink, type AreaScope } from "../../scope.ts";
import { listTaskRequests } from "../../taskRequests.ts";
import { plain } from "../../text.ts";
import { addDays, localDate, localToIso } from "../../time.ts";
import type { ToolSpec } from "../ports.ts";
import { VisualOutput, buildChart, buildComparisonTable, type Visual } from "./visuals.ts";

/**
 * Herramientas del asistente. Reglas de seguridad:
 * - Todas son de sólo lectura y usan las mismas consultas que la app.
 * - El modelo nunca escribe SQL.
 * - El scope viene de la sesión y no es un argumento: aunque un mensaje lo pida,
 *   el modelo no tiene forma de consultar otra área ni las tareas de otra persona.
 */
interface Tool {
    spec: ToolSpec;
    /** Qué se le muestra a la persona mientras corre. */
    label: string;
    run: (args: unknown, scope: AreaScope) => unknown;
}

const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
const textArg = z.string().max(120).nullable().optional();
const limitArg = z.number().int().min(1).max(30).nullable().optional();
const periodArgs = {
    desde: dateArg.describe("Inicio del periodo, YYYY-MM-DD. Por defecto, hace 29 días."),
    hasta: dateArg.describe("Fin del periodo, YYYY-MM-DD, incluido. Por defecto, hoy."),
};

function period(args: { desde?: string | null; hasta?: string | null }) {
    const hasta = args.hasta ?? localDate();
    const desde = args.desde ?? addDays(hasta, -29);
    return desde <= hasta ? { desde, hasta } : { desde: hasta, hasta: desde };
}

function tool<S extends z.ZodObject>(name: string, label: string, description: string, schema: S, run: (args: z.infer<S>, scope: AreaScope) => unknown): Tool {
    const parameters = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
    delete parameters.$schema;
    return { spec: { name, description, parameters }, label, run: (args, scope) => run(schema.parse(args), scope) };
}

const clientCore = (name: string) => plain(name).trim().replace(/^(hotel|casa)\s+/, "");

/** Un nombre puede tener variantes en el catálogo ("ABU", "Hotel ABU"): se devuelven todas. */
function matchIds(table: "clients" | "departments" | "categories" | "chats" | "action_types", query: string, scope: AreaScope): number[] {
    if (table === "clients") {
        // "Hotel Uniko", "Uniko" y "hotel uniko" son el mismo cliente escrito distinto.
        const needle = clientCore(query);
        return db.all<{ id: number; name: string }>("SELECT id, name FROM clients").filter((row) => clientCore(row.name).includes(needle)).map((row) => row.id);
    }
    const rows = db.all<{ id: number; name: string }>(`SELECT x.id, x.name FROM ${table} x WHERE ${scope.on("x")}`);
    const needle = plain(query).trim();
    return rows.filter((row) => plain(row.name).includes(needle)).map((row) => row.id);
}

/** Personas atendidas cuyo nombre contiene el texto, dentro del alcance. */
function matchSubjects(query: string, scope: AreaScope): number[] {
    const needle = plain(query).trim();
    return db
        .all<{ id: number; name: string }>(`SELECT s.id, s.name FROM action_subjects s WHERE ${scope.on("s")} AND s.merged_into IS NULL`)
        .filter((person) => plain(person.name).includes(needle))
        .map((person) => person.id);
}

function matchPeople(query: string, scope: AreaScope): number[] {
    const needle = plain(query).trim();
    return db
        .all<{ id: number; name: string }>(
            `SELECT DISTINCT u.id, u.name FROM users u JOIN user_areas ua ON ua.user_id = u.id WHERE ua.area_id IN (${scope.areaIds.join(",")})`,
        )
        .filter((person) => plain(person.name).includes(needle))
        .map((person) => person.id);
}

const shortText = (text: string, max = 220) => (text.length > max ? `${text.slice(0, max)}…` : text);
const incidentUrl = (id: number, areaId: number) => areaLink(`/incidencias/${id}`, areaId);

const indicadores = tool(
    "indicadores_periodo",
    "Contando incidencias y tareas",
    "Totales de un periodo: incidencias generadas, atendidas, abiertas, sin tareas, mal ubicadas; tareas asignadas, realizadas, pendientes, en revisión, atrasadas y días promedio para atender. Puede comparar contra otro periodo.",
    z.object({
        ...periodArgs,
        comparar_desde: dateArg.describe("Inicio del periodo de comparación."),
        comparar_hasta: dateArg.describe("Fin del periodo de comparación."),
    }),
    (args, scope) => {
        const today = localDate();
        const { desde, hasta } = period(args);
        const atrasadas = overdueNow(scope, today);
        const result: Record<string, unknown> = {
            periodo: { desde, hasta },
            ...periodSummary(scope, isoRange(desde, hasta), today),
            // `tasks.overdue` cuenta sólo las de incidencias del periodo; esto es lo que hay atrasado hoy en total.
            tareas_atrasadas_hoy_en_total: { total: atrasadas.reduce((sum, row) => sum + row.total, 0), por_responsable: atrasadas },
        };
        if (args.comparar_desde && args.comparar_hasta) {
            result.comparacion = { periodo: { desde: args.comparar_desde, hasta: args.comparar_hasta }, ...periodSummary(scope, isoRange(args.comparar_desde, args.comparar_hasta), today) };
        }
        return result;
    },
);

const ranking = tool(
    "ranking",
    "Armando el ranking",
    "Cuenta y ordena incidencias o tareas por una dimensión. Sirve para: qué cliente tiene más incidencias, qué categoría ocurre más, qué departamento, grupo de WhatsApp, quién reporta más, prioridad, área, acción asignada, responsable con más tareas, o persona_atendida: a quién se capacitó o retroalimentó más seguido (cuenta tareas realizadas por la fecha en que se atendió, con desglose por acción). Las canceladas no cuentan. Si preguntan quién tiene más atrasos sin decir un periodo, usa el campo atrasadas_hoy_en_total.",
    z.object({
        dimension: z.enum(["cliente", "categoria", "departamento", "grupo", "reportero", "prioridad", "area", "accion", "responsable", "persona_atendida"]),
        accion: textArg.describe("Sólo con persona_atendida: contar sólo esta acción, por ejemplo Retroalimentación."),
        ...periodArgs,
        comparar_desde: dateArg.describe("Si se da, cada fila trae también su valor en este periodo."),
        comparar_hasta: dateArg,
        limite: limitArg.describe("Máximo de filas; por defecto 10."),
    }),
    (args, scope) => {
        const today = localDate();
        const { desde, hasta } = period(args);
        const range = isoRange(desde, hasta);
        const limit = args.limite ?? 10;
        let rows: unknown[];
        if (args.dimension === "persona_atendida") {
            const actions = args.accion ? matchIds("action_types", args.accion, scope) : undefined;
            rows = subjectRanking(scope, desde, hasta, args.comparar_desde ?? undefined, args.comparar_hasta ?? undefined, actions)
                .map((row) => ({ nombre: row.name, ...(row.group ? { es_un_equipo: true } : {}), veces: row.total, ...(args.comparar_desde ? { antes: row.previous } : {}), por_accion: row.actions }));
        } else if (args.dimension === "accion") rows = actionTypeCounts(scope, range);
        else if (args.dimension === "responsable") {
            // Lo atrasado de hoy no depende del periodo: se da aparte para no subcontarlo.
            const overdueToday = new Map(overdueNow(scope, today).map((row) => [row.name, row.total]));
            rows = assigneeCounts(scope, range, today)
                .map(({ overdue, ...row }) => ({ ...row, atrasadas_de_este_periodo: overdue, atrasadas_hoy_en_total: overdueToday.get(row.name) ?? 0 }));
        }
        else if (args.comparar_desde && args.comparar_hasta) rows = comparedCounts(scope, args.dimension as Dimension, range, isoRange(args.comparar_desde, args.comparar_hasta));
        else rows = groupedCounts(scope, args.dimension as Dimension, range);
        return { periodo: { desde, hasta }, dimension: args.dimension, total_filas: rows.length, filas: rows.slice(0, limit) };
    },
);

const buscarIncidencias = tool(
    "buscar_incidencias",
    "Buscando incidencias",
    "Lista incidencias con filtros. Devuelve folio, enlace, fecha, descripción, cliente, departamento, categoría, prioridad, estado y avance de tareas.",
    z.object({
        texto: textArg.describe("Palabras a buscar en la descripción, folio o quién reportó."),
        estado: z.enum(["abierta", "atendida", "cancelada", "sin-tareas"]).nullable().optional(),
        prioridad: z.enum(["alta", "media", "baja"]).nullable().optional(),
        cliente: textArg,
        categoria: textArg,
        departamento: textArg,
        grupo: textArg,
        ...periodArgs,
        limite: limitArg.describe("Máximo de resultados; por defecto 10."),
    }),
    (args, scope) => {
        const filters: Parameters<typeof listIncidents>[1] = {
            search: args.texto ?? undefined,
            status: args.estado ?? undefined,
            priority: args.prioridad ?? undefined,
            pageSize: args.limite ?? 10,
        };
        if (args.cliente) filters.clientIds = matchIds("clients", args.cliente, scope);
        if (args.categoria) filters.categoryIds = matchIds("categories", args.categoria, scope);
        if (args.departamento) filters.departmentIds = matchIds("departments", args.departamento, scope);
        if (args.grupo) filters.chatIds = matchIds("chats", args.grupo, scope);
        if (args.desde) filters.from = localToIso(args.desde);
        if (args.hasta) filters.to = localToIso(addDays(args.hasta, 1));
        const page = listIncidents(scope, filters);
        return {
            total: page.total,
            mostrando: page.items.length,
            incidencias: page.items.map((item) => ({
                folio: item.folioLabel,
                enlace: incidentUrl(item.id, item.area.id),
                area: item.area.name,
                fecha: item.reportedAt,
                descripcion: shortText(item.description),
                reporto: item.reporter,
                clientes: item.clients.map((x) => x.name),
                departamentos: item.departments.map((x) => x.name),
                categoria: item.category?.name ?? null,
                prioridad: item.priority,
                estado: item.status,
                tareas: `${item.tasksDone}/${item.tasksTotal}`,
                tareas_atrasadas: item.tasksOverdue,
            })),
        };
    },
);

const detalleIncidencia = tool(
    "detalle_incidencia",
    "Abriendo la incidencia",
    "Detalle completo de una incidencia por folio (LAV-0301 o 301): datos, mensajes originales, tareas, apelaciones e historial.",
    z.object({ folio: z.string().max(20) }),
    (args, scope) => {
        const match = args.folio.trim().match(/^(?:([a-zA-Z0-9]+)-)?0*(\d+)$/);
        if (!match) return { error: "Folio inválido" };
        const rows = db.all<{ id: number; code: string }>(
            `SELECT i.id, a.code FROM incidents i JOIN areas a ON a.id = i.area_id WHERE ${scope.incidents("i")} AND i.folio = ?`,
            Number(match[2]),
        );
        const found = match[1] ? rows.filter((row) => row.code.toLowerCase() === match[1]!.toLowerCase()) : rows;
        if (found.length === 0) return { error: "No hay una incidencia con ese folio a la que tengas acceso" };
        if (found.length > 1) return { error: "Ese número existe en varias áreas; pide el folio con prefijo", opciones: found.map((row) => `${row.code}-${match[2]!.padStart(4, "0")}`) };
        const item = getIncident(scope, found[0]!.id);
        return {
            folio: item.folioLabel,
            enlace: incidentUrl(item.id, item.area.id),
            area: item.area.name,
            descripcion: item.description,
            fecha: item.reportedAt,
            reporto: item.reporter,
            clientes: item.clients.map((x) => x.name),
            departamentos: item.departments.map((x) => x.name),
            categoria: item.category?.name ?? null,
            prioridad: item.priority,
            estado: item.status,
            grupos: item.chats.map((x) => x.name),
            fotos_o_videos: item.mediaCount,
            mensajes: item.reports.flatMap((report) => report.messages.map((message) => ({ de: message.senderName, tipo: message.kind, texto: shortText(message.text, 300) }))).slice(0, 20),
            tareas: item.tasks.map((task) => ({
                accion: task.actionType.name,
                que_hacer: task.topic,
                responsable: task.assignee.name,
                estado: task.status,
                atrasada: task.overdue,
                fecha_limite: task.dueDate,
                se_atendio_a: task.subjects,
                fecha_realizada: task.doneDate,
                solicitud_abierta: task.openRequest ? { tipo: task.openRequest.kind, motivo: task.openRequest.reason } : null,
            })),
            historial: item.events.slice(-15).map((event) => ({ quien: event.userName, que: event.detail, cuando: event.createdAt })),
        };
    },
);

const buscarTareas = tool(
    "buscar_tareas",
    "Revisando tareas",
    "Lista tareas de seguimiento y cuántas hay, las más vencidas primero. Filtra por estado (pendiente, atrasada, realizada, en_revision), responsable, acción, cliente y persona atendida (a quién se capacitó o retroalimentó). IMPORTANTE: desde y hasta filtran por la fecha en que se REPORTÓ la incidencia; para saber lo atrasado o pendiente de hoy NO pases fechas.",
    z.object({
        estado: z.enum(["pendiente", "atrasada", "realizada", "en_revision"]).nullable().optional(),
        responsable: textArg,
        accion: textArg,
        cliente: textArg,
        persona_atendida: textArg.describe("Tareas en las que se atendió a esta persona."),
        ...periodArgs,
        limite: limitArg.describe("Máximo de resultados; por defecto 10."),
    }),
    (args, scope) => {
        const today = localDate();
        // "Atrasadas hoy" no significa "reportadas hoy": ese filtro daría cero aunque haya decenas.
        const openToday = (args.estado === "atrasada" || args.estado === "pendiente") && args.desde === today && (!args.hasta || args.hasta === today);
        if (openToday) {
            args.desde = null;
            args.hasta = null;
        }
        const where = [scope.tasks("t"), "i.status != 'cancelada'"];
        const params: string[] = [];
        if (args.estado === "atrasada") { where.push("t.status = 'pendiente' AND t.due_date < ?"); params.push(today); }
        else if (args.estado) { where.push("t.status = ?"); params.push(args.estado); }
        if (args.responsable) where.push(`t.assignee_id IN (${matchPeople(args.responsable, scope).join(",") || "0"})`);
        if (args.accion) where.push(`t.action_type_id IN (${matchIds("action_types", args.accion, scope).join(",") || "0"})`);
        if (args.cliente) where.push(`EXISTS (SELECT 1 FROM incident_clients l WHERE l.incident_id = i.id AND l.client_id IN (${matchIds("clients", args.cliente, scope).join(",") || "0"}))`);
        if (args.persona_atendida) where.push(`EXISTS (SELECT 1 FROM task_subjects ts WHERE ts.task_id = t.id AND ts.subject_id IN (${matchSubjects(args.persona_atendida, scope).join(",") || "0"}))`);
        if (args.desde) { where.push("i.reported_at >= ?"); params.push(localToIso(args.desde)); }
        if (args.hasta) { where.push("i.reported_at < ?"); params.push(localToIso(addDays(args.hasta, 1))); }
        const clause = where.join(" AND ");
        const total = db.get<{ total: number }>(`SELECT COUNT(*) AS total FROM tasks t JOIN incidents i ON i.id = t.incident_id WHERE ${clause}`, ...params)!.total;
        const rows = db.all<TaskRow>(`${TASK_SELECT} WHERE ${clause} ORDER BY t.due_date IS NULL, t.due_date ASC LIMIT ?`, ...params, args.limite ?? 10);
        return {
            total,
            mostrando: rows.length,
            tareas: serializeTasks(rows).map((task) => ({
                folio: task.folioLabel,
                enlace: incidentUrl(task.incidentId, task.area.id),
                area: task.area.name,
                accion: task.actionType.name,
                que_hacer: shortText(task.topic),
                responsable: task.assignee.name,
                estado: task.status,
                atrasada: task.overdue,
                fecha_limite: task.dueDate,
                clientes: task.clients.map((x) => x.name),
                se_atendio_a: task.subjects || null,
                fecha_realizada: task.doneDate,
            })),
        };
    },
);

const seguimiento = tool(
    "seguimiento_responsables",
    "Revisando el seguimiento",
    "Por responsable: tareas asignadas, realizadas, pendientes, en revisión y atrasadas en un periodo, más las atrasadas de hoy sin importar el periodo.",
    z.object(periodArgs),
    (args, scope) => {
        const today = localDate();
        const { desde, hasta } = period(args);
        return { periodo: { desde, hasta }, por_responsable: assigneeCounts(scope, isoRange(desde, hasta), today), atrasadas_hoy: overdueNow(scope, today) };
    },
);

const serieTiempo = tool(
    "serie_tiempo",
    "Viendo la tendencia",
    "Cifras de incidencias por día, semana o mes, sin mostrarlas. Si la persona quiere VER una tendencia, usa crear_grafica con tipo tendencia.",
    z.object({ agrupar: z.enum(["dia", "semana", "mes"]), ...periodArgs }),
    (args, scope) => {
        const { desde, hasta } = period(args);
        const days = dailyCounts(scope, isoRange(desde, hasta));
        if (args.agrupar === "dia") return { periodo: { desde, hasta }, serie: days.map((row) => ({ periodo: row.day, total: row.total })) };
        const buckets = new Map<string, number>();
        for (const row of days) {
            let key = row.day.slice(0, 7);
            if (args.agrupar === "semana") {
                const [y, m, d] = row.day.split("-").map(Number);
                const weekday = (new Date(y!, m! - 1, d!).getDay() + 6) % 7;
                key = addDays(row.day, -weekday);
            }
            buckets.set(key, (buckets.get(key) ?? 0) + row.total);
        }
        return { periodo: { desde, hasta }, serie: [...buckets].map(([periodo, total]) => ({ periodo, total })) };
    },
);

const apelaciones = tool(
    "apelaciones_y_correcciones",
    "Revisando apelaciones",
    "Apelaciones y correcciones de tareas, pendientes o ya resueltas. Un supervisor sólo ve las suyas.",
    z.object({ estado: z.enum(["pendientes", "resueltas"]).nullable().optional(), limite: limitArg }),
    (args, scope) => {
        const rows = listTaskRequests(scope, args.estado === "resueltas" ? "resolved" : "pending").filter((row) => scope.isAdmin || row.requester.id === scope.user.id);
        return {
            total: rows.length,
            solicitudes: rows.slice(0, args.limite ?? 10).map((row) => ({
                tipo: row.kind === "appeal" ? "apelación" : "corrección",
                campo: row.fieldLabel,
                folio: row.task.folioLabel,
                enlace: incidentUrl(row.task.incidentId, row.area.id),
                de: row.requester.name,
                motivo: shortText(row.reason),
                tarea: shortText(row.task.topic),
                estado: row.status,
                resolucion: row.resolutionNote || null,
                creada: row.createdAt,
            })),
        };
    },
);

const catalogos = tool(
    "catalogos",
    "Consultando catálogos",
    "Nombres disponibles en un catálogo, para saber cómo se llama un cliente, categoría, departamento, grupo, acción, responsable o persona atendida.",
    z.object({ tipo: z.enum(["clientes", "categorias", "departamentos", "grupos", "acciones", "responsables", "personas_atendidas"]) }),
    (args, scope) => {
        const names = (sql: string) => db.all<{ name: string }>(sql).map((row) => row.name);
        switch (args.tipo) {
            case "clientes": return names("SELECT name FROM clients WHERE active = 1 ORDER BY name");
            case "categorias": return names(`SELECT DISTINCT x.name FROM categories x WHERE ${scope.on("x")} AND x.active = 1 ORDER BY x.name`);
            case "departamentos": return names(`SELECT DISTINCT x.name FROM departments x WHERE ${scope.on("x")} AND x.active = 1 ORDER BY x.name`);
            case "grupos": return names(`SELECT DISTINCT x.name FROM chats x WHERE ${scope.on("x")} ORDER BY x.name`);
            case "acciones": return names(`SELECT DISTINCT x.name FROM action_types x WHERE ${scope.on("x")} AND x.active = 1 ORDER BY x.name`);
            case "personas_atendidas": return names(`SELECT DISTINCT x.name FROM action_subjects x WHERE ${scope.on("x")} AND x.active = 1 AND x.merged_into IS NULL ORDER BY x.name`);
            default:
                return names(`SELECT DISTINCT u.name FROM users u JOIN user_areas ua ON ua.user_id = u.id WHERE ua.area_id IN (${scope.areaIds.join(",")}) AND u.active = 1 ORDER BY u.name`);
        }
    },
);

const dimensionArg = z.enum(["cliente", "categoria", "departamento", "grupo", "reportero", "prioridad", "area", "accion", "responsable", "persona_atendida"]);
const measureArg = z.enum(["incidencias", "tareas", "realizadas", "pendientes", "atrasadas"]);
const filterArgs = {
    cliente: textArg.describe("Sólo este cliente."),
    categoria: textArg.describe("Sólo esta categoría."),
    departamento: textArg.describe("Sólo este departamento."),
    grupo: textArg.describe("Sólo este grupo de WhatsApp."),
    prioridad: z.enum(["alta", "media", "baja"]).nullable().optional(),
};

/** Traduce nombres a ids dentro del alcance; un nombre sin coincidencias se le avisa al modelo. */
function resolveFilter(args: { cliente?: string | null; categoria?: string | null; departamento?: string | null; grupo?: string | null; prioridad?: "alta" | "media" | "baja" | null }, scope: AreaScope) {
    const filter: AnalyticsFilter = {};
    const missing: string[] = [];
    const pick = (value: string | null | undefined, table: "clients" | "categories" | "departments" | "chats", set: (ids: number[]) => void) => {
        if (!value) return;
        const found = matchIds(table, value, scope);
        if (found.length === 0) missing.push(value);
        set(found);
    };
    pick(args.cliente, "clients", (ids) => { filter.clientIds = ids; });
    pick(args.categoria, "categories", (ids) => { filter.categoryIds = ids; });
    pick(args.departamento, "departments", (ids) => { filter.departmentIds = ids; });
    pick(args.grupo, "chats", (ids) => { filter.chatIds = ids; });
    if (args.prioridad) filter.priority = args.prioridad;
    return { filter, missing };
}

const grafica = tool(
    "crear_grafica",
    "Creando la gráfica",
    `Muestra una gráfica en el chat. El servidor consulta los datos reales: tú sólo eliges qué graficar y no hace falta consultar antes.
Tipos: "ranking" (barras por dimensión), "comparacion" (barras de dos periodos por dimensión), "tendencia" (línea en el tiempo, opcionalmente contra otro periodo), "seguimiento" (avance por responsable: realizadas, en plazo, atrasadas).`,
    z.object({
        tipo: z.enum(["ranking", "comparacion", "tendencia", "seguimiento"]),
        titulo: z.string().min(3).max(90).describe("Título corto que diga qué se ve, sin fechas."),
        medida: measureArg.nullable().optional().describe("Qué se cuenta. Por defecto, incidencias."),
        dimension: dimensionArg.nullable().optional().describe("Requerida en ranking y comparacion."),
        agrupar: z.enum(["dia", "semana", "mes"]).nullable().optional().describe("Sólo en tendencia. Por defecto se elige según el largo del periodo."),
        ...periodArgs,
        comparar_desde: dateArg.describe("Periodo contra el cual comparar. En comparacion, por defecto el anterior equivalente."),
        comparar_hasta: dateArg,
        ...filterArgs,
        limite: z.number().int().min(2).max(15).nullable().optional().describe("Máximo de barras; por defecto 10."),
    }),
    (args, scope) => {
        const { filter, missing } = resolveFilter(args, scope);
        if (missing.length) return { error: `No encontré: ${missing.join(", ")}. Revisa el nombre con la herramienta catalogos.` };
        return buildChart(args, scope, filter);
    },
);

const tablaComparativa = tool(
    "crear_tabla_comparativa",
    "Armando la tabla",
    `Muestra una tabla comparativa en el chat con datos reales del servidor; no hace falta consultar antes.
Modos: "periodos" (todos los indicadores, un periodo contra otro), "dimension" (cada cliente, categoría, etc. con ahora, antes y cambio), "detalle" (varias medidas lado a lado por cada valor de una dimensión; con "solo" compara valores específicos, como dos clientes).`,
    z.object({
        modo: z.enum(["periodos", "dimension", "detalle"]),
        titulo: z.string().min(3).max(90).describe("Título corto, sin fechas."),
        medida: measureArg.nullable().optional().describe("Sólo en modo dimension. Por defecto, incidencias."),
        dimension: dimensionArg.nullable().optional().describe("Requerida en dimension y detalle."),
        solo: z.array(z.string().min(1).max(60)).max(8).nullable().optional().describe("Sólo en detalle: los valores a comparar, por ejemplo [\"Uniko\", \"Majagua\"]."),
        ...periodArgs,
        comparar_desde: dateArg.describe("Periodo contra el cual comparar. Por defecto, el anterior equivalente."),
        comparar_hasta: dateArg,
        ...filterArgs,
        limite: z.number().int().min(2).max(20).nullable().optional().describe("Máximo de filas; por defecto 12."),
    }),
    (args, scope) => {
        const { filter, missing } = resolveFilter(args, scope);
        if (missing.length) return { error: `No encontré: ${missing.join(", ")}. Revisa el nombre con la herramienta catalogos.` };
        // Al comparar clientes concretos, cada uno suma todas sus variantes del catálogo.
        let clientGroups: { name: string; ids: number[] }[] | undefined;
        if (args.modo === "detalle" && args.dimension === "cliente" && args.solo?.length) {
            clientGroups = args.solo.map((name) => ({ name, ids: matchIds("clients", name, scope) }));
            const unknown = clientGroups.filter((group) => group.ids.length === 0).map((group) => group.name);
            if (unknown.length) return { error: `No encontré: ${unknown.join(", ")}. Revisa el nombre con la herramienta catalogos.` };
        }
        return buildComparisonTable(args, scope, filter, clientGroups);
    },
);

export const TOOLS: Tool[] = [indicadores, ranking, buscarIncidencias, detalleIncidencia, buscarTareas, seguimiento, serieTiempo, apelaciones, catalogos, grafica, tablaComparativa];

export const toolSpecs = (): ToolSpec[] => TOOLS.map((item) => item.spec);

export const toolLabel = (name: string) => TOOLS.find((item) => item.spec.name === name)?.label ?? "Consultando";

const MAX_RESULT_CHARS = 14_000;

/** Corre una herramienta. Un error se le devuelve al modelo para que corrija, no rompe la conversación. */
export function executeTool(name: string, rawArguments: string, scope: AreaScope): { content: string; visual: Visual | null } {
    const found = TOOLS.find((item) => item.spec.name === name);
    if (!found) return { content: JSON.stringify({ error: `No existe la herramienta ${name}` }), visual: null };
    try {
        const output = found.run(rawArguments ? JSON.parse(rawArguments) : {}, scope);
        // Las gráficas van a la persona; al modelo sólo le llegan sus cifras para comentarlas.
        const visual = output instanceof VisualOutput ? output.visual : null;
        const result = JSON.stringify(
            output instanceof VisualOutput
                ? { ...(output.summary as object), nota_para_responder: "La persona YA ve esta gráfica o tabla completa. No repitas sus filas ni hagas otra tabla: responde en una o dos frases con lo que hay que notar." }
                : output,
        );
        return { content: result.length > MAX_RESULT_CHARS ? `${result.slice(0, MAX_RESULT_CHARS)}… (resultado recortado; pide menos filas o un filtro)` : result, visual };
    } catch (error) {
        if (error instanceof z.ZodError) {
            return { content: JSON.stringify({ error: "Argumentos inválidos", detalle: error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")}: ${issue.message}`) }), visual: null };
        }
        console.error(`[asistente] ${name}:`, error);
        return { content: JSON.stringify({ error: "No se pudo consultar" }), visual: null };
    }
}

export const runTool = (name: string, rawArguments: string, scope: AreaScope): string => executeTool(name, rawArguments, scope).content;

