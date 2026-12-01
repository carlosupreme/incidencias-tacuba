import {
    type AnalyticsFilter, type AnyDimension, type Count, type Measure, aggregateProfile, assigneeCounts, dailyMeasure, dimensionProfiles, isoRange, measureCounts, periodSummary,
} from "../../analytics.ts";
import type { AreaScope } from "../../scope.ts";
import { plain } from "../../text.ts";
import { addDays, localDate } from "../../time.ts";

/**
 * Gráficas y tablas del asistente.
 *
 * El modelo elige QUÉ mostrar; las cifras las calcula siempre el servidor con
 * las mismas consultas de la app y dentro del scope de quien pregunta. Así un
 * número de una gráfica no puede ser inventado.
 */
export type Tone = "bien" | "mal" | "igual";
export interface DeltaCell { delta: number; text: string; tone: Tone }
export type TableCell = string | DeltaCell;

interface VisualBase {
    title: string;
    /** Qué se cuenta y de qué periodo. */
    subtitle: string;
    generatedAt: string;
}

export interface BarsVisual extends VisualBase {
    kind: "bars";
    dimensionLabel: string;
    unit: string;
    currentLabel: string;
    previousLabel: string | null;
    /** Hacia dónde es bueno que se mueva: colorea los cambios. */
    good: "up" | "down" | "neutral";
    rows: { label: string; value: number; previous: number | null }[];
    hidden: number;
}

export interface LineVisual extends VisualBase {
    kind: "line";
    unit: string;
    currentLabel: string;
    previousLabel: string | null;
    points: { label: string; value: number; previousLabel: string | null; previous: number | null }[];
    /** Aviso para no leer como caída un periodo que aún no termina. */
    note: string | null;
}

export interface StackVisual extends VisualBase {
    kind: "stack";
    rows: { label: string; done: number; open: number; overdue: number; total: number }[];
}

export interface TableVisual extends VisualBase {
    kind: "table";
    columns: { key: string; label: string; numeric: boolean }[];
    rows: Record<string, TableCell>[];
    hidden: number;
}

export type Visual = BarsVisual | LineVisual | StackVisual | TableVisual;

/** Lo que produce una herramienta visual: la gráfica para la persona y sus cifras para el modelo. */
export class VisualOutput {
    readonly visual: Visual;
    readonly summary: unknown;
    constructor(visual: Visual, summary: unknown) {
        this.visual = visual;
        this.summary = summary;
    }
}

const MEASURE_LABEL: Record<Measure, string> = {
    incidencias: "Incidencias",
    tareas: "Tareas asignadas",
    realizadas: "Tareas realizadas",
    pendientes: "Tareas pendientes",
    atrasadas: "Tareas atrasadas",
};
const MEASURE_UNIT: Record<Measure, string> = { incidencias: "incidencias", tareas: "tareas", realizadas: "realizadas", pendientes: "pendientes", atrasadas: "atrasadas" };
const MEASURE_GOOD: Record<Measure, "up" | "down" | "neutral"> = { incidencias: "down", tareas: "neutral", realizadas: "up", pendientes: "down", atrasadas: "down" };
const DIMENSION_LABEL: Record<AnyDimension, string> = {
    cliente: "Cliente", categoria: "Categoría", departamento: "Departamento", grupo: "Grupo", reportero: "Quién reportó",
    prioridad: "Prioridad", area: "Área", accion: "Acción", responsable: "Responsable", persona_atendida: "Persona atendida",
};

const FAR_PAST = "2000-01-01";
const parse = (date: string) => {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(y!, m! - 1, d!);
};
const spanDays = (from: string, to: string) => Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000) + 1;
const short = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });
const monthYear = new Intl.DateTimeFormat("es-MX", { month: "long", year: "numeric" });
const monthShort = new Intl.DateTimeFormat("es-MX", { month: "short", year: "2-digit" });
const dayLabel = (date: string) => short.format(parse(date)).replace(".", "");

export function rangeLabel(from: string, to: string): string {
    if (from === FAR_PAST) return "Todo el historial";
    const start = parse(from);
    const end = parse(to);
    const isWholeMonth = start.getDate() === 1 && new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1).getDate() === 1 && from.slice(0, 7) === to.slice(0, 7);
    if (isWholeMonth) return monthYear.format(start);
    if (from === to) return dayLabel(from);
    if (from.slice(0, 7) === to.slice(0, 7)) return `${start.getDate()} al ${dayLabel(to)}`;
    return `${dayLabel(from)} al ${dayLabel(to)}`;
}

/** El periodo anterior equivalente. Un mes en curso se mide contra los mismos días del mes pasado. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
    const start = parse(from);
    if (start.getDate() === 1 && from.slice(0, 7) === to.slice(0, 7)) {
        const prevStart = localDate(new Date(start.getFullYear(), start.getMonth() - 1, 1));
        const prevEnd = localDate(new Date(start.getFullYear(), start.getMonth(), 0));
        const sameDay = addDays(prevStart, spanDays(from, to) - 1);
        return { from: prevStart, to: sameDay > prevEnd ? prevEnd : sameDay };
    }
    const prevTo = addDays(from, -1);
    return { from: addDays(prevTo, 1 - spanDays(from, to)), to: prevTo };
}

interface PeriodArgs {
    desde?: string | null;
    hasta?: string | null;
    comparar_desde?: string | null;
    comparar_hasta?: string | null;
}

function periods(args: PeriodArgs, measure: Measure, wantsComparison: boolean, today: string) {
    const to = args.hasta ?? today;
    // "¿Qué está atrasado?" sin fechas es sobre hoy, no sobre lo reportado este mes.
    const backlog = !args.desde && (measure === "pendientes" || measure === "atrasadas");
    const from = args.desde ?? (backlog ? FAR_PAST : addDays(to, -29));
    const [start, end] = from <= to ? [from, to] : [to, from];
    let previous: { from: string; to: string } | null = null;
    if (args.comparar_desde && args.comparar_hasta) previous = { from: args.comparar_desde, to: args.comparar_hasta };
    else if (wantsComparison && start !== FAR_PAST) previous = previousPeriod(start, end);
    return { from: start, to: end, previous };
}

const describeFilter = (filter: AnalyticsFilter, args: { cliente?: string | null; categoria?: string | null; departamento?: string | null; grupo?: string | null; prioridad?: string | null }) => {
    const parts = [args.cliente, args.categoria, args.departamento, args.grupo].filter(Boolean) as string[];
    if (filter.priority) parts.push(`prioridad ${filter.priority}`);
    return parts.length ? `, ${parts.join(", ")}` : "";
};

const scopeLabel = (scope: AreaScope) => (scope.current ? scope.current.name : "Todas las áreas");

function deltaCell(now: number, before: number, good: "up" | "down" | "neutral"): DeltaCell {
    const delta = now - before;
    const tone: Tone = delta === 0 || good === "neutral" ? "igual" : delta > 0 === (good === "up") ? "bien" : "mal";
    const text = delta === 0 ? "igual" : before === 0 ? "nuevo" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)}`;
    return { delta, text, tone };
}

/**
 * Lo que recibe el modelo para comentar: "Sin categoría" va aparte, porque es
 * trabajo pendiente de clasificar y no la causa más frecuente.
 */
function forModel<T extends Record<string, unknown>>(rows: T[], key: string) {
    const unclassified = rows.find((row) => row[key] === "Sin categoría");
    return { filas: rows.filter((row) => row !== unclassified), ...(unclassified ? { sin_clasificar: unclassified } : {}) };
}

/** No repite en el subtítulo lo que el título ya dice. */
const subtitleFor = (title: string, what: string, rest: string) => (plain(title).includes(plain(what)) ? rest : `${what}. ${rest}`);

/** "Sin categoría" no es una causa: va al final aunque sea la más numerosa. */
const lastIfEmpty = <T extends { name: string }>(rows: T[]) => [...rows].sort((a, b) => Number(a.name === "Sin categoría") - Number(b.name === "Sin categoría"));

// --- Gráficas ---

export interface ChartArgs extends PeriodArgs {
    tipo: "ranking" | "comparacion" | "tendencia" | "seguimiento";
    titulo: string;
    medida?: Measure | null;
    dimension?: AnyDimension | null;
    agrupar?: "dia" | "semana" | "mes" | null;
    cliente?: string | null;
    categoria?: string | null;
    departamento?: string | null;
    grupo?: string | null;
    prioridad?: "alta" | "media" | "baja" | null;
    limite?: number | null;
}

function bucketKey(day: string, by: "dia" | "semana" | "mes"): string {
    if (by === "dia") return day;
    if (by === "mes") return `${day.slice(0, 7)}-01`;
    return addDays(day, -((parse(day).getDay() + 6) % 7));
}

function bucketLabel(key: string, by: "dia" | "semana" | "mes"): string {
    if (by === "mes") return monthShort.format(parse(key)).replace(".", "");
    return by === "semana" ? `Sem. ${dayLabel(key)}` : dayLabel(key);
}

function buckets(rows: { day: string; total: number }[], from: string, to: string, by: "dia" | "semana" | "mes") {
    const totals = new Map<string, number>();
    for (let day = from; day <= to; day = addDays(day, 1)) {
        const key = bucketKey(day, by);
        if (!totals.has(key)) totals.set(key, 0);
    }
    for (const row of rows) {
        const key = bucketKey(row.day, by);
        if (totals.has(key)) totals.set(key, totals.get(key)! + row.total);
    }
    return [...totals].map(([key, total]) => ({ key, label: bucketLabel(key, by), total }));
}

export function buildChart(args: ChartArgs, scope: AreaScope, filter: AnalyticsFilter): VisualOutput | { sin_datos: true; periodo: string } | { error: string } {
    const today = localDate();
    const generatedAt = new Date().toISOString();
    const measure: Measure = args.medida ?? (args.dimension === "persona_atendida" ? "realizadas" : args.dimension === "responsable" || args.dimension === "accion" ? "tareas" : "incidencias");
    const period = periods(args, measure, args.tipo === "comparacion", today);
    const range = isoRange(period.from, period.to);
    const where = `${scopeLabel(scope)}${describeFilter(filter, args)}`;
    const nowLabel = rangeLabel(period.from, period.to);
    const beforeLabel = period.previous ? rangeLabel(period.previous.from, period.previous.to) : null;
    const empty = { sin_datos: true as const, periodo: nowLabel };

    if (args.tipo === "seguimiento") {
        const rows = assigneeCounts(scope, range, today, filter).map((row) => ({
            label: row.name,
            done: row.done,
            open: row.pending - row.overdue,
            overdue: row.overdue,
            total: row.total,
        }));
        if (rows.length === 0) return empty;
        const visual: StackVisual = { kind: "stack", title: args.titulo, subtitle: `${where}, incidencias de ${nowLabel}`, generatedAt, rows };
        return new VisualOutput(visual, { mostrada: true, periodo: nowLabel, filas: rows });
    }

    if (args.tipo === "tendencia") {
        const days = spanDays(period.from === FAR_PAST ? addDays(today, -364) : period.from, period.to);
        const by = args.agrupar ?? (days <= 45 ? "dia" : days <= 200 ? "semana" : "mes");
        const from = period.from === FAR_PAST ? addDays(today, -364) : period.from;
        const current = buckets(dailyMeasure(scope, measure, from, period.to, today, filter), from, period.to, by);
        const before = period.previous ? buckets(dailyMeasure(scope, measure, period.previous.from, period.previous.to, today, filter), period.previous.from, period.previous.to, by) : [];
        if (current.every((point) => point.total === 0) && before.every((point) => point.total === 0)) return empty;
        // Un mes o semana que no ha terminado parece una caída si no se aclara.
        const lastKey = current.at(-1)?.key;
        const bucketEnd = lastKey ? (by === "mes" ? localDate(new Date(parse(lastKey).getFullYear(), parse(lastKey).getMonth() + 1, 0)) : by === "semana" ? addDays(lastKey, 6) : lastKey) : period.to;
        const partial = by !== "dia" && period.to < bucketEnd;
        const length = Math.max(current.length, before.length);
        const points = Array.from({ length }, (_, index) => ({
            label: current[index]?.label ?? "",
            value: current[index]?.total ?? 0,
            previousLabel: before[index]?.label ?? null,
            previous: period.previous ? before[index]?.total ?? null : null,
        })).filter((_, index) => index < current.length || index < before.length);
        const visual: LineVisual = {
            kind: "line",
            title: args.titulo,
            subtitle: subtitleFor(args.titulo, `${MEASURE_LABEL[measure]} por ${by === "dia" ? "día" : by}`, beforeLabel ? where : `${where}, ${rangeLabel(from, period.to)}`),
            generatedAt,
            unit: MEASURE_UNIT[measure],
            currentLabel: rangeLabel(from, period.to),
            previousLabel: beforeLabel,
            points: points.slice(0, current.length || length),
            note: partial ? `${current.at(-1)!.label} va parcial: datos hasta el ${dayLabel(period.to)}.` : null,
        };
        const sum = (list: { total: number }[]) => list.reduce((acc, item) => acc + item.total, 0);
        const peak = current.reduce((best, point) => (point.total > best.total ? point : best), current[0]!);
        return new VisualOutput(visual, { mostrada: true, periodo: visual.currentLabel, total: sum(current), total_comparacion: period.previous ? sum(before) : null, pico: { periodo: peak.label, total: peak.total }, ultimo_periodo_parcial: partial });
    }

    if (!args.dimension) return { error: "Falta la dimensión para esta gráfica." };
    const limit = args.limite ?? 10;
    const currentRows = lastIfEmpty(measureCounts(scope, args.dimension, measure, range, today, filter));
    const beforeMap = period.previous
        ? new Map<string, number>(measureCounts(scope, args.dimension, measure, isoRange(period.previous.from, period.previous.to), today, filter).map((row: Count) => [row.name, row.total]))
        : null;
    if (currentRows.length === 0 && !beforeMap?.size) return empty;

    const names = new Set(currentRows.map((row) => row.name));
    const merged = [
        ...currentRows.map((row) => ({ label: row.name, value: row.total, previous: beforeMap ? beforeMap.get(row.name) ?? 0 : null })),
        ...[...(beforeMap ?? [])].filter(([name]) => !names.has(name)).map(([label, previous]) => ({ label, value: 0, previous })),
    ];
    const rows = merged.slice(0, limit);
    const visual: BarsVisual = {
        kind: "bars",
        title: args.titulo,
        subtitle: subtitleFor(args.titulo, `${MEASURE_LABEL[measure]} por ${DIMENSION_LABEL[args.dimension].toLowerCase()}`, beforeLabel ? where : `${where}, ${nowLabel}`),
        generatedAt,
        dimensionLabel: DIMENSION_LABEL[args.dimension],
        unit: MEASURE_UNIT[measure],
        currentLabel: nowLabel,
        previousLabel: beforeLabel,
        good: MEASURE_GOOD[measure],
        rows,
        hidden: merged.length - rows.length,
    };
    return new VisualOutput(visual, { mostrada: true, periodo: nowLabel, comparado_con: beforeLabel, ...forModel(rows, "label"), filas_no_mostradas: visual.hidden });
}

// --- Tablas comparativas ---

export interface TableArgs extends PeriodArgs {
    modo: "periodos" | "dimension" | "detalle";
    titulo: string;
    medida?: Measure | null;
    dimension?: AnyDimension | null;
    solo?: string[] | null;
    cliente?: string | null;
    categoria?: string | null;
    departamento?: string | null;
    grupo?: string | null;
    prioridad?: "alta" | "media" | "baja" | null;
    limite?: number | null;
}

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);
const pctText = (value: number | null) => (value === null ? "–" : `${value}%`);

function pointsCell(now: number | null, before: number | null, good: "up" | "down"): TableCell {
    if (now === null || before === null) return "–";
    const delta = now - before;
    const tone: Tone = delta === 0 ? "igual" : delta > 0 === (good === "up") ? "bien" : "mal";
    return { delta, text: delta === 0 ? "igual" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)} pts`, tone };
}

export function buildComparisonTable(
    args: TableArgs,
    scope: AreaScope,
    filter: AnalyticsFilter,
    clientGroups?: { name: string; ids: number[] }[],
): VisualOutput | { sin_datos: true; periodo: string } | { error: string } {
    const today = localDate();
    const generatedAt = new Date().toISOString();
    const where = `${scopeLabel(scope)}${describeFilter(filter, args)}`;
    const limit = args.limite ?? 12;

    if (args.modo === "periodos") {
        const period = periods(args, "incidencias", true, today);
        const previous = period.previous!;
        const a = periodSummary(scope, isoRange(period.from, period.to), today, filter);
        const b = periodSummary(scope, isoRange(previous.from, previous.to), today, filter);
        if (a.incidents.total === 0 && b.incidents.total === 0) return { sin_datos: true, periodo: rangeLabel(period.from, period.to) };
        const nowLabel = rangeLabel(period.from, period.to);
        const beforeLabel = rangeLabel(previous.from, previous.to);
        const count = (label: string, now: number, before: number, good: "up" | "down" | "neutral") => ({ indicador: label, ahora: String(now), antes: String(before), cambio: deltaCell(now, before, good) });
        const pct = (label: string, nowPart: number, nowAll: number, beforePart: number, beforeAll: number) => {
            const [now, before] = [percent(nowPart, nowAll), percent(beforePart, beforeAll)];
            return { indicador: label, ahora: pctText(now), antes: pctText(before), cambio: pointsCell(now, before, "up") };
        };
        const days = (() => {
            const [now, before] = [a.tasks.avgDays ?? null, b.tasks.avgDays ?? null];
            const delta = now !== null && before !== null ? Math.round((now - before) * 10) / 10 : null;
            const cambio: TableCell = delta === null ? "–" : { delta, text: delta === 0 ? "igual" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)} días`, tone: delta === 0 ? "igual" : delta < 0 ? "bien" : "mal" };
            return { indicador: "Días promedio para atender", ahora: now === null ? "–" : String(now), antes: before === null ? "–" : String(before), cambio };
        })();
        const rows: Record<string, TableCell>[] = [
            count("Incidencias generadas", a.incidents.total!, b.incidents.total!, "down"),
            pct("Incidencias atendidas", a.incidents.attended!, a.incidents.total!, b.incidents.attended!, b.incidents.total!),
            count("Sin tareas asignadas", a.incidents.withoutTasks!, b.incidents.withoutTasks!, "down"),
            count("Tareas asignadas", a.tasks.total!, b.tasks.total!, "neutral"),
            pct("Tareas realizadas", a.tasks.done!, a.tasks.total!, b.tasks.done!, b.tasks.total!),
            count("Tareas atrasadas", a.tasks.overdue!, b.tasks.overdue!, "down"),
            days,
        ];
        const visual: TableVisual = {
            kind: "table",
            title: args.titulo,
            subtitle: where,
            generatedAt,
            columns: [
                { key: "indicador", label: "Indicador", numeric: false },
                { key: "ahora", label: nowLabel, numeric: true },
                { key: "antes", label: beforeLabel, numeric: true },
                { key: "cambio", label: "Cambio", numeric: true },
            ],
            rows,
            hidden: 0,
        };
        return new VisualOutput(visual, { mostrada: true, periodo: nowLabel, comparado_con: beforeLabel, filas: rows });
    }

    if (!args.dimension) return { error: "Falta la dimensión para esta tabla." };
    const dimensionLabel = DIMENSION_LABEL[args.dimension];

    if (args.modo === "dimension") {
        const measure: Measure = args.medida ?? (args.dimension === "persona_atendida" ? "realizadas" : args.dimension === "responsable" || args.dimension === "accion" ? "tareas" : "incidencias");
        const period = periods(args, measure, true, today);
        if (!period.previous) return { error: "Indica un periodo para poder comparar." };
        const now = measureCounts(scope, args.dimension, measure, isoRange(period.from, period.to), today, filter);
        const before = new Map(measureCounts(scope, args.dimension, measure, isoRange(period.previous.from, period.previous.to), today, filter).map((row) => [row.name, row.total]));
        const seen = new Set(now.map((row) => row.name));
        const all = lastIfEmpty([...now, ...[...before].filter(([name]) => !seen.has(name)).map(([name]) => ({ name, total: 0 }))]);
        if (all.length === 0) return { sin_datos: true, periodo: rangeLabel(period.from, period.to) };
        const good = MEASURE_GOOD[measure];
        const rows: Record<string, TableCell>[] = all.slice(0, limit).map((row) => {
            const previous = before.get(row.name) ?? 0;
            return { nombre: row.name, ahora: String(row.total), antes: String(previous), cambio: deltaCell(row.total, previous, good) };
        });
        const nowLabel = rangeLabel(period.from, period.to);
        const beforeLabel = rangeLabel(period.previous.from, period.previous.to);
        const visual: TableVisual = {
            kind: "table",
            title: args.titulo,
            subtitle: subtitleFor(args.titulo, MEASURE_LABEL[measure], where),
            generatedAt,
            columns: [
                { key: "nombre", label: dimensionLabel, numeric: false },
                { key: "ahora", label: nowLabel, numeric: true },
                { key: "antes", label: beforeLabel, numeric: true },
                { key: "cambio", label: "Cambio", numeric: true },
            ],
            rows,
            hidden: all.length - rows.length,
        };
        return new VisualOutput(visual, { mostrada: true, periodo: nowLabel, comparado_con: beforeLabel, ...forModel(rows, "nombre"), filas_no_mostradas: visual.hidden });
    }

    const period = periods(args, "incidencias", false, today);
    const detailRange = isoRange(period.from, period.to);
    let profiles = clientGroups
        ? clientGroups.map((group) => aggregateProfile(scope, group.name, detailRange, today, { ...filter, clientIds: group.ids }))
        : dimensionProfiles(scope, args.dimension, detailRange, today, filter);
    if (clientGroups) {
        if (profiles.every((row) => row.incidents === 0)) return { sin_datos: true, periodo: rangeLabel(period.from, period.to) };
    } else if (args.solo?.length) {
        const wanted = args.solo.map((name) => plain(name).trim());
        profiles = profiles.filter((row) => wanted.some((name) => plain(row.name).includes(name)));
    }
    if (profiles.length === 0) return { sin_datos: true, periodo: rangeLabel(period.from, period.to) };
    const rows: Record<string, TableCell>[] = lastIfEmpty(profiles).slice(0, limit).map((row) => ({
        nombre: row.name,
        incidencias: String(row.incidents),
        atendidas: pctText(percent(row.attended, row.incidents)),
        abiertas: String(row.open),
        alta: String(row.high),
        tareas: String(row.tasks),
        realizadas: pctText(percent(row.done, row.tasks)),
        atrasadas: String(row.overdue),
    }));
    const visual: TableVisual = {
        kind: "table",
        title: args.titulo,
        subtitle: `${where}, ${rangeLabel(period.from, period.to)}`,
        generatedAt,
        columns: [
            { key: "nombre", label: dimensionLabel, numeric: false },
            { key: "incidencias", label: "Incidencias", numeric: true },
            { key: "atendidas", label: "Atendidas", numeric: true },
            { key: "abiertas", label: "Abiertas", numeric: true },
            { key: "alta", label: "Prioridad alta", numeric: true },
            { key: "tareas", label: "Tareas", numeric: true },
            { key: "realizadas", label: "Realizadas", numeric: true },
            { key: "atrasadas", label: "Atrasadas", numeric: true },
        ],
        rows,
        hidden: profiles.length - rows.length,
    };
    return new VisualOutput(visual, { mostrada: true, periodo: rangeLabel(period.from, period.to), ...forModel(rows, "nombre"), filas_no_mostradas: visual.hidden });
}
