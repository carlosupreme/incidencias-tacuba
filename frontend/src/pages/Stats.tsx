import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
    ArrowDown, ArrowUp, BadgeCheck, Building2, ChevronRight, CircleCheck, ClipboardList, MapPin, MessageCircle, Minus, Tag, TrendingDown, TrendingUp,
    TriangleAlert, UserRound, Users, Layers, type LucideIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, query } from "../api.ts";
import { niceScale, useWidth } from "../components/chartKit.ts";
import { Loading, Segmented } from "../components/ui.tsx";
import { addDays, daysInRange, fmtDay, fmtDayMonth, localDate, monthEnd, monthName, monthStart, plural } from "../format.ts";
import { useArea, useUser } from "../hooks.ts";
import type { Compared, Count, Stats, SubjectCount } from "../types.ts";

// ---------- Periodos ----------

type Preset = "mes" | "mes-pasado" | "30" | "90" | "otro";

const PRESETS: { value: Preset; label: string }[] = [
    { value: "mes", label: "Este mes" },
    { value: "mes-pasado", label: "Mes pasado" },
    { value: "30", label: "30 días" },
    { value: "90", label: "90 días" },
    { value: "otro", label: "Otro" },
];

interface Period {
    from: string;
    to: string;
    prevFrom: string;
    prevTo: string;
    /** "En lo que va de noviembre" */
    lead: string;
    /** Nombre corto de cada serie: "Noviembre" / "Octubre". */
    now: string;
    before: string;
    /** "que en los mismos días de octubre" */
    versus: string;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * El periodo elegido y contra qué se compara. "Este mes" se mide contra los
 * mismos días del mes pasado: comparar medio mes contra un mes entero siempre
 * daría una baja que no existe.
 */
function buildPeriod(preset: Preset, custom: { from: string; to: string }, today: string): Period {
    if (preset === "mes") {
        const from = monthStart(today);
        const prevFrom = monthStart(today, -1);
        const sameDay = addDays(prevFrom, daysInRange(from, today) - 1);
        const prevTo = sameDay > monthEnd(prevFrom) ? monthEnd(prevFrom) : sameDay;
        const [month, last] = [monthName(from.slice(0, 7)), monthName(prevFrom.slice(0, 7))];
        return { from, to: today, prevFrom, prevTo, lead: `En lo que va de ${month}`, now: capital(month), before: `${capital(last)}, mismos días`, versus: `que en los mismos días de ${last}` };
    }
    if (preset === "mes-pasado") {
        const from = monthStart(today, -1);
        const prevFrom = monthStart(today, -2);
        const [month, last] = [monthName(from.slice(0, 7)), monthName(prevFrom.slice(0, 7))];
        return { from, to: monthEnd(from), prevFrom, prevTo: monthEnd(prevFrom), lead: `En ${month}`, now: capital(month), before: capital(last), versus: `que en ${last}` };
    }
    const [from, to] = preset === "otro" ? [custom.from, custom.to] : [addDays(today, 1 - Number(preset)), today];
    const days = daysInRange(from, to);
    const prevTo = addDays(from, -1);
    const prevFrom = addDays(prevTo, 1 - days);
    if (preset === "otro") {
        return { from, to, prevFrom, prevTo, lead: `Del ${fmtDayMonth(from)} al ${fmtDayMonth(to)}`, now: "Este periodo", before: `${days} días anteriores`, versus: `que en los ${days} días anteriores` };
    }
    return { from, to, prevFrom, prevTo, lead: `En los últimos ${days} días`, now: `Últimos ${days} días`, before: `${days} días anteriores`, versus: `que en los ${days} días anteriores` };
}

// ---------- Variaciones ----------

const percent = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);

/**
 * Cuánto cambió algo. La flecha dice hacia dónde; el color, si eso es bueno o
 * malo (más incidencias es malo, más tareas realizadas es bueno).
 */
function Delta({ diff, text, good }: { diff: number; text: string; good: "up" | "down" }) {
    const tone = diff === 0 ? "igual" : diff > 0 === (good === "up") ? "bien" : "mal";
    const Glyph = diff > 0 ? ArrowUp : diff < 0 ? ArrowDown : Minus;
    return <span className={`delta ${tone}`}><Glyph aria-hidden="true" />{text}</span>;
}

function countDelta(now: number, previous: number): { diff: number; text: string } {
    const diff = now - previous;
    if (diff === 0) return { diff, text: "igual" };
    if (previous === 0) return { diff, text: "antes 0" };
    return { diff, text: `${Math.round((Math.abs(diff) / previous) * 100)}%` };
}

// ---------- Tendencia: este periodo contra el anterior ----------

function series(rows: { day: string; total: number }[], from: string, to: string): number[] {
    const byDay = new Map(rows.map((row) => [row.day, row.total]));
    return Array.from({ length: daysInRange(from, to) }, (_, index) => byDay.get(addDays(from, index)) ?? 0);
}

const chunk = (values: number[], size: number) =>
    Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, index * size + size).reduce((sum, value) => sum + value, 0));
const accumulate = (values: number[]) => values.map(((sum) => (value: number) => (sum += value))(0));

function TrendChart({ data, period }: { data: Stats; period: Period }) {
    const [mode, setMode] = useState<"acumulado" | "diario">("acumulado");
    const [ref, width] = useWidth<HTMLDivElement>();
    const [hover, setHover] = useState<number | null>(null);

    const days = daysInRange(data.from, data.to);
    const step = days > 45 ? 7 : 1;
    const shape = (values: number[]) => (mode === "acumulado" ? accumulate(chunk(values, step)) : chunk(values, step));
    const current = shape(series(data.byDay, data.from, data.to));
    const previous = shape(series(data.previousByDay, data.previousFrom, data.previousTo));
    const label = (from: string, index: number) => (step === 7 ? `Semana del ${fmtDayMonth(addDays(from, index * 7))}` : fmtDayMonth(addDays(from, index)));

    const H = 248;
    const margin = { left: 34, right: 40, top: 14, bottom: 26 };
    const points = Math.max(current.length, previous.length, 2);
    const plotWidth = Math.max(width - margin.left - margin.right, 10);
    const { top, ticks } = niceScale(Math.max(1, ...current, ...previous));
    const x = (index: number) => margin.left + (index * plotWidth) / (points - 1);
    const y = (value: number) => margin.top + (1 - value / top) * (H - margin.top - margin.bottom);
    const line = (values: number[]) => values.map((value, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(" ");
    const base = y(0);

    const lastCurrent = current.length - 1;
    const lastPrevious = previous.length - 1;
    // Si las dos líneas terminan casi a la misma altura, sólo se rotula la del periodo actual.
    const labelPrevious = lastPrevious >= 0 && (lastPrevious !== lastCurrent || Math.abs(y(previous[lastPrevious]!) - y(current[lastCurrent] ?? 0)) > 16);
    const focus = hover === null ? null : Math.min(hover, points - 1);

    const pick = (clientX: number, bounds: DOMRect) => setHover(Math.max(0, Math.min(points - 1, Math.round(((clientX - bounds.left - margin.left) / plotWidth) * (points - 1)))));
    const unit = mode === "acumulado" ? "acumuladas" : step === 7 ? "en la semana" : "ese día";

    return (
        <section className="panel">
            <div className="fila entre" style={{ marginBottom: "0.5rem" }}>
                <div>
                    <h2>Incidencias: este periodo contra el anterior</h2>
                    <div className="leyenda">
                        <span><i className="clave actual" />{period.now}</span>
                        <span><i className="clave antes" />{period.before}</span>
                    </div>
                </div>
                <Segmented label="Forma de la gráfica" value={mode} onChange={setMode} options={[{ value: "acumulado", label: "Acumulado" }, { value: "diario", label: step === 7 ? "Por semana" : "Por día" }]} />
            </div>

            <div className="tendencia" ref={ref}>
                {width > 0 && (
                    <svg
                        width={width}
                        height={H}
                        role="img"
                        tabIndex={0}
                        aria-label={`${period.now}: ${current[lastCurrent] ?? 0} incidencias ${unit}. ${period.before}: ${previous[lastPrevious] ?? 0}. Usa las flechas para recorrer los valores.`}
                        onPointerMove={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
                        onPointerDown={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
                        onPointerLeave={() => setHover(null)}
                        onBlur={() => setHover(null)}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowRight") setHover((index) => Math.min(points - 1, (index ?? -1) + 1));
                            else if (event.key === "ArrowLeft") setHover((index) => Math.max(0, (index ?? points) - 1));
                            else if (event.key === "Escape") setHover(null);
                            else return;
                            event.preventDefault();
                        }}
                    >
                        {ticks.map((tick) => (
                            <g key={tick}>
                                <line className="rejilla-y" x1={margin.left} x2={width - margin.right} y1={y(tick)} y2={y(tick)} />
                                <text className="eje" x={margin.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">{tick}</text>
                            </g>
                        ))}
                        {[0, Math.floor(lastCurrent / 2), lastCurrent].filter((index, position, all) => index >= 0 && all.indexOf(index) === position).map((index) => (
                            <text key={index} className="eje" x={x(index)} y={H - 6} textAnchor={index === 0 ? "start" : index === lastCurrent && lastCurrent === points - 1 ? "end" : "middle"}>
                                {fmtDayMonth(addDays(data.from, index * step))}
                            </text>
                        ))}

                        {previous.length > 1 && <path className="linea antes" d={line(previous)} />}
                        {current.length > 1 && <path className="area" d={`${line(current)} L${x(lastCurrent).toFixed(1)},${base} L${x(0).toFixed(1)},${base} Z`} />}
                        {current.length > 1 && <path className="linea actual" d={line(current)} />}

                        {lastPrevious >= 0 && <circle className="punto antes" cx={x(lastPrevious)} cy={y(previous[lastPrevious]!)} r={4} />}
                        {lastCurrent >= 0 && <circle className="punto actual" cx={x(lastCurrent)} cy={y(current[lastCurrent]!)} r={4.5} />}
                        {labelPrevious && <text className="fin" x={x(lastPrevious) + 9} y={y(previous[lastPrevious]!)} dy="0.32em">{previous[lastPrevious]}</text>}
                        {lastCurrent >= 0 && <text className="fin fuerte" x={x(lastCurrent) + 9} y={y(current[lastCurrent]!)} dy="0.32em">{current[lastCurrent]}</text>}

                        {focus !== null && (
                            <g>
                                <line className="cursor" x1={x(focus)} x2={x(focus)} y1={margin.top} y2={base} />
                                {focus <= lastPrevious && <circle className="punto antes" cx={x(focus)} cy={y(previous[focus]!)} r={4} />}
                                {focus <= lastCurrent && <circle className="punto actual" cx={x(focus)} cy={y(current[focus]!)} r={4.5} />}
                            </g>
                        )}
                    </svg>
                )}
                {focus !== null && (
                    <div className={`globo-dato${x(focus) > width / 2 ? " izquierda" : ""}`} style={{ left: x(focus) }} role="status">
                        {focus <= lastCurrent && (
                            <div><i className="clave actual" /><strong>{current[focus]}</strong> {unit}<span>{label(data.from, focus)}</span></div>
                        )}
                        {focus <= lastPrevious && (
                            <div><i className="clave antes" /><strong>{previous[focus]}</strong> {unit}<span>{label(data.previousFrom, focus)}</span></div>
                        )}
                    </div>
                )}
            </div>

            <details className="tabla-datos">
                <summary>Ver estos datos en tabla</summary>
                <div style={{ overflowX: "auto" }}>
                    <table className="tabla">
                        <thead><tr><th>{step === 7 ? "Semana" : "Día"}</th><th className="num">{period.now}</th><th>{step === 7 ? "Semana" : "Día"}</th><th className="num">{period.before}</th></tr></thead>
                        <tbody>
                            {Array.from({ length: points }, (_, index) => (
                                <tr key={index}>
                                    <td>{index <= lastCurrent ? label(data.from, index) : ""}</td><td className="num">{current[index] ?? ""}</td>
                                    <td>{index <= lastPrevious ? label(data.previousFrom, index) : ""}</td><td className="num">{previous[index] ?? ""}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </section>
    );
}

// ---------- Historial de seis meses ----------

function MonthColumns({ title, note, items }: { title: string; note: string; items: { key: string; value: number; display: string; detail: string }[] }) {
    const max = Math.max(1, ...items.map((item) => item.value));
    return (
        <div className="meses">
            <h3>{title}</h3>
            <p className="chico suave">{note}</p>
            <ol>
                {items.map((item, index) => {
                    const current = index === items.length - 1;
                    return (
                        <li key={item.key} tabIndex={0} title={item.detail} aria-label={item.detail}>
                            <span className="valor">{item.display}</span>
                            <i className={current ? "actual" : ""} style={{ height: `${Math.max((item.value / max) * 100, item.value > 0 ? 3 : 0)}%` }} />
                            <span className={`mes${current ? " actual" : ""}`}>{monthName(item.key, true)}</span>
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}

// ---------- Desgloses comparados ----------

/** Lista que empieza corta y se alarga a petición: cinco renglones dicen lo importante. */
function useShortList<T>(rows: T[], limit = 5) {
    const [all, setAll] = useState(false);
    const shown = all ? rows : rows.slice(0, limit);
    const toggle = rows.length > limit && (
        <button className="boton texto chico" type="button" onClick={() => setAll(!all)}>{all ? "Mostrar menos" : `Mostrar los ${rows.length}`}</button>
    );
    return [shown, toggle] as const;
}

function CompareBars({ rows, before, empty }: { rows: Compared[]; before: string; empty: string }) {
    const present = rows.filter((row) => row.total > 0);
    const [shown, toggle] = useShortList(present);
    const max = Math.max(1, ...present.flatMap((row) => [row.total, row.previous]));
    if (present.length === 0) return <p className="suave">{empty}</p>;
    return (
        <>
            <div className="leyenda"><span><i className="clave barra" />Ahora</span><span><i className="clave marca" />{before}</span></div>
            <ul className="comparadas">
                {shown.map((row) => {
                    const delta = countDelta(row.total, row.previous);
                    return (
                        <li key={row.name} title={`${row.name}: ahora ${row.total}, antes ${row.previous}`}>
                            <span className="nombre">{row.name}</span>
                            <strong>{row.total}</strong>
                            <Delta diff={delta.diff} good="down" text={delta.diff === 0 ? "igual" : row.previous === 0 ? "nuevo" : `${delta.diff > 0 ? "+" : "−"}${Math.abs(delta.diff)}`} />
                            <span className="riel">
                                <i style={{ width: `${(row.total / max) * 100}%` }} />
                                {row.previous > 0 && <b style={{ left: `${(row.previous / max) * 100}%` }} />}
                            </span>
                        </li>
                    );
                })}
            </ul>
            {toggle}
        </>
    );
}

/** Quién recibió seguimiento más seguido, y de qué fue. */
function SubjectBars({ rows, before }: { rows: SubjectCount[]; before: string }) {
    const present = rows.filter((row) => row.total > 0);
    const [shown, toggle] = useShortList(present);
    const max = Math.max(1, ...present.flatMap((row) => [row.total, row.previous]));
    if (present.length === 0) return <p className="suave">Nadie registrado en este periodo. Aparecen al registrar el seguimiento de una tarea.</p>;
    return (
        <>
            <div className="leyenda"><span><i className="clave barra" />Ahora</span><span><i className="clave marca" />{before}</span></div>
            <ul className="comparadas">
                {shown.map((row) => {
                    const delta = countDelta(row.total, row.previous);
                    const actions = row.actions.map((action) => `${action.name} ${action.total}`).join(" · ");
                    return (
                        <li key={row.name} title={`${row.name}: ${row.total} ${row.total === 1 ? "vez" : "veces"} (${actions}); antes ${row.previous}`}>
                            <span className="nombre">{row.name}{row.group && <span className="sello gris equipo">Equipo</span>}</span>
                            <strong>{row.total}</strong>
                            <Delta diff={delta.diff} good="down" text={delta.diff === 0 ? "igual" : row.previous === 0 ? "nuevo" : `${delta.diff > 0 ? "+" : "−"}${Math.abs(delta.diff)}`} />
                            <span className="riel">
                                <i style={{ width: `${(row.total / max) * 100}%` }} />
                                {row.previous > 0 && <b style={{ left: `${(row.previous / max) * 100}%` }} />}
                            </span>
                            <span className="acciones-persona chico suave">{actions}</span>
                        </li>
                    );
                })}
            </ul>
            {toggle}
        </>
    );
}

function PlainBars({ rows, empty }: { rows: Count[]; empty: string }) {
    const [shown, toggle] = useShortList(rows);
    const max = Math.max(1, ...rows.map((row) => row.total));
    if (rows.length === 0) return <p className="suave">{empty}</p>;
    return (
        <>
            <ul className="comparadas sin-cambio">
                {shown.map((row) => (
                    <li key={row.name}>
                        <span className="nombre">{row.name}</span>
                        <strong>{row.total}</strong>
                        <span className="riel"><i style={{ width: `${(row.total / max) * 100}%` }} /></span>
                    </li>
                ))}
            </ul>
            {toggle}
        </>
    );
}

/**
 * Renglón que se despliega, como los de Ajustes: cerrado dice lo esencial en
 * una línea; abierto muestra el detalle. Así la página no recibe con siete
 * tablas a la vez.
 */
function Disclosure({ icon: Glyph, title, summary, children }: { icon: LucideIcon; title: string; summary: ReactNode; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    const id = useId();
    return (
        <li className={open ? "abierto" : ""}>
            <button type="button" className="desglose" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
                <span className="icono"><Glyph aria-hidden="true" /></span>
                <span className="texto">
                    <span className="nombre">{title}</span>
                    <span className="chico suave">{summary}</span>
                </span>
                <ChevronRight className="flecha" aria-hidden="true" />
            </button>
            <div className="plegable" id={id} role="region" aria-label={title} inert={!open}>
                <div><div className="detalle">{children}</div></div>
            </div>
        </li>
    );
}

/** "Hotel Uniko, 3 (antes 0)": el primero del desglose, dicho en una línea. */
function leader(rows: (Count | Compared)[], empty: string): ReactNode {
    const first = rows.find((row) => row.total > 0);
    if (!first) return empty;
    const others = rows.filter((row) => row.total > 0).length - 1;
    return (
        <>
            {first.name}, {first.total}
            {"previous" in first && first.previous !== first.total ? ` (antes ${first.previous})` : ""}
            {others > 0 ? ` y ${others} más` : ""}
        </>
    );
}

// ---------- Resumen en palabras ----------

interface Insight { tone: "bien" | "mal" | "ojo"; icon: LucideIcon; text: ReactNode }

function buildInsights(data: Stats, supervisor: boolean): Insight[] {
    const list: Insight[] = [];
    const { current, previous } = data;

    // Se destaca a una persona; un equipo entero no dice a quién hay que acompañar.
    const person = data.bySubject.find((row) => !row.group);
    if (person && person.total >= 2) {
        const main = person.actions[0]!;
        list.push({
            tone: person.total > person.previous ? "mal" : "ojo",
            icon: Users,
            text: <>A quien más seguimiento se dio fue a <strong>{person.name}</strong>: {person.total} veces{person.actions.length > 1 ? `, sobre todo ${main.name.toLowerCase()} (${main.total})` : ` de ${main.name.toLowerCase()}`}{person.previous > 0 ? `; antes ${person.previous}` : ""}.</>,
        });
    }

    const movers = [...data.byClient].sort((a, b) => b.total - b.previous - (a.total - a.previous));
    const riser = movers[0];
    const faller = movers.at(-1);
    if (riser && riser.total - riser.previous >= 2) {
        list.push({ tone: "mal", icon: TrendingUp, text: <><strong>{riser.name}</strong> subió de {riser.previous} a {riser.total} incidencias.</> });
    }
    if (faller && faller.previous - faller.total >= 2) {
        list.push({ tone: "bien", icon: TrendingDown, text: <><strong>{faller.name}</strong> bajó de {faller.previous} a {faller.total}.</> });
    }

    const category = data.byCategory.find((row) => row.name !== "Sin categoría" && row.total > 0);
    if (category) {
        const share = percent(category.total, current.incidents.total);
        const trend = category.total > category.previous ? `, y va al alza (antes ${category.previous})` : category.total < category.previous ? `, aunque bajó (antes ${category.previous})` : "";
        list.push({ tone: category.total > category.previous ? "mal" : "ojo", icon: TriangleAlert, text: <>La causa más frecuente es <strong>{category.name}</strong>: {category.total} de {current.incidents.total} ({share}%){trend}.</> });
    }

    const rate = percent(current.tasks.done, current.tasks.total);
    const rateBefore = percent(previous.tasks.done, previous.tasks.total);
    if (rate !== null) {
        const better = rateBefore !== null && rate >= rateBefore;
        list.push({
            tone: rateBefore === null || better ? "bien" : "mal",
            icon: CircleCheck,
            text: <>Se realizó el <strong>{rate}%</strong> de las tareas asignadas ({current.tasks.done} de {current.tasks.total}){rateBefore !== null ? `; en el periodo anterior, el ${rateBefore}%` : ""}.</>,
        });
    }

    const overdue = data.overdueNow.reduce((sum, row) => sum + row.total, 0);
    if (current.tasks.inReview > 0) {
        list.push({ tone: "ojo", icon: TriangleAlert, text: <><Link to={supervisor ? "/tareas" : "/apelaciones"}><strong>{plural(current.tasks.inReview, "tarea", "tareas")}</strong></Link> en apelación o corrección, con el plazo en pausa.</> });
    }
    if (overdue > 0) {
        list.push({
            tone: "mal",
            icon: TriangleAlert,
            text: supervisor
                ? <>Hoy tienes <Link to="/tareas?estado=atrasada"><strong>{plural(overdue, "tarea atrasada", "tareas atrasadas")}</strong></Link>.</>
                : <>Hoy hay <Link to="/tareas?estado=atrasada"><strong>{plural(overdue, "tarea atrasada", "tareas atrasadas")}</strong></Link>: {data.overdueNow.map((row) => `${row.name} ${row.total}`).join(", ")}.</>,
        });
    }
    if (current.incidents.withoutTasks > 0) {
        list.push({ tone: "ojo", icon: TriangleAlert, text: <><Link to="/incidencias?estado=sin-tareas"><strong>{plural(current.incidents.withoutTasks, "incidencia", "incidencias")}</strong></Link> del periodo {current.incidents.withoutTasks === 1 ? "sigue" : "siguen"} sin tareas asignadas.</> });
    }
    return list;
}

function Tile({ label, value, note, children }: { label: string; value: ReactNode; note: string; children?: ReactNode }) {
    return (
        <div className="cifra">
            <span className="rotulo">{label}</span>
            <span className="numero">{value}</span>
            {children}
            <span className="chico suave">{note}</span>
        </div>
    );
}

// ---------- Página ----------

export function StatsPage() {
    const { current: area, isAll } = useArea();
    const supervisor = useUser().role !== "admin";
    const today = localDate();
    const [preset, setPreset] = useState<Preset>("mes");
    const [custom, setCustom] = useState({ from: addDays(today, -29), to: today });
    const period = buildPeriod(preset, custom, today);

    const params = { from: period.from, to: period.to, prevFrom: period.prevFrom, prevTo: period.prevTo };
    const { data, isPlaceholderData } = useQuery({ queryKey: ["incidents", "stats", params], queryFn: () => api.get<Stats>(`/stats${query(params)}`), placeholderData: keepPreviousData });
    if (!data) return <Loading />;

    const { current, previous } = data;
    const total = current.incidents.total;
    const change = countDelta(total, previous.incidents.total);
    const difference = Math.abs(total - previous.incidents.total);

    const attended = percent(current.incidents.attended, total);
    const attendedBefore = percent(previous.incidents.attended, previous.incidents.total);
    const done = percent(current.tasks.done, current.tasks.total);
    const doneBefore = percent(previous.tasks.done, previous.tasks.total);
    const days = current.tasks.avgDays;
    const daysBefore = previous.tasks.avgDays;
    const overdue = data.overdueNow.reduce((sum, row) => sum + row.total, 0);
    const insights = buildInsights(data, supervisor);

    const points = (now: number | null, before: number | null, good: "up" | "down") =>
        now !== null && before !== null ? <Delta diff={now - before} good={good} text={now === before ? "igual" : `${Math.abs(now - before)} ${Math.abs(now - before) === 1 ? "punto" : "puntos"}`} /> : null;

    // "Sin categoría" no es una causa: va al final aunque sea la más numerosa.
    const categories = [...data.byCategory].sort((a, b) => Number(a.name === "Sin categoría") - Number(b.name === "Sin categoría"));
    const rightChat = percent(total - current.incidents.wrongChat, total);
    const identified = percent(total - current.incidents.unidentified, total);

    return (
        <>
            <div className="titulo">
                <div>
                    <h1>Indicadores</h1>
                    <p className="suave">{isAll ? "Todas las áreas" : area?.name}{supervisor ? ", sólo tus tareas y sus incidencias" : ""}. Del {fmtDay(data.from)} al {fmtDay(data.to)}, comparado con {fmtDayMonth(data.previousFrom)} a {fmtDay(data.previousTo)}</p>
                </div>
            </div>

            <section className="panel" style={{ marginBottom: "1rem" }}>
                <h2>Cómo vamos: últimos seis meses</h2>
                <div className="multiples">
                    <MonthColumns
                        title="Incidencias reportadas"
                        note="El mes en curso va parcial."
                        items={data.byMonth.map((month) => ({ key: month.month, value: month.total, display: String(month.total), detail: `${capital(monthName(month.month))}: ${month.total} incidencias reportadas` }))}
                    />
                    <MonthColumns
                        title="Tareas realizadas"
                        note="Porcentaje de las tareas asignadas a las incidencias de cada mes."
                        items={data.byMonth.map((month) => {
                            const share = percent(month.tasksDone, month.tasks);
                            return { key: month.month, value: share ?? 0, display: share === null ? "–" : `${share}%`, detail: `${capital(monthName(month.month))}: ${month.tasksDone} de ${month.tasks} tareas realizadas` };
                        })}
                    />
                </div>
            </section>

            <div className="fila" style={{ marginBottom: "1rem" }}>
                <Segmented label="Periodo" value={preset} options={PRESETS} onChange={setPreset} />
                {preset === "otro" && (
                    <>
                        <input className="entrada" style={{ width: "auto" }} type="date" aria-label="Desde" value={custom.from} max={custom.to} onChange={(event) => event.target.value && setCustom({ ...custom, from: event.target.value })} />
                        <input className="entrada" style={{ width: "auto" }} type="date" aria-label="Hasta" value={custom.to} min={custom.from} max={today} onChange={(event) => event.target.value && setCustom({ ...custom, to: event.target.value })} />
                    </>
                )}
            </div>

            <div className="pila" style={{ opacity: isPlaceholderData ? 0.5 : 1, transition: "opacity 150ms" }}>
                <div className="resumen">
                    <section className="panel protagonista">
                        <p className="suave">{period.lead}</p>
                        <p className="gran-numero">{total}</p>
                        <p className="unidad">{total === 1 ? "incidencia reportada" : "incidencias reportadas"}</p>
                        <p className="fila" style={{ marginTop: "0.5rem" }}>
                            <Delta diff={change.diff} good="down" text={change.text} />
                            <span>
                                {difference === 0 ? `Lo mismo ${period.versus}` : `${difference} ${total > previous.incidents.total ? "más" : "menos"} ${period.versus}`} ({previous.incidents.total}).
                            </span>
                        </p>
                    </section>

                    <section className="panel">
                        <h2>En resumen</h2>
                        {insights.length === 0 ? <p className="suave">No hay cambios que destacar en este periodo.</p> : (
                            <ul className="hallazgos">
                                {insights.map((insight, index) => (
                                    <li key={index} className={insight.tone}><insight.icon aria-hidden="true" /><span>{insight.text}</span></li>
                                ))}
                            </ul>
                        )}
                    </section>
                </div>

                <div className="cifras">
                    <Tile label="Incidencias atendidas" value={attended === null ? "–" : `${attended}%`} note={`${current.incidents.attended} de ${total}; antes ${attendedBefore === null ? "sin datos" : `${attendedBefore}%`}`}>
                        {points(attended, attendedBefore, "up")}
                    </Tile>
                    <Tile label="Tareas realizadas" value={done === null ? "–" : `${done}%`} note={`${current.tasks.done} de ${current.tasks.total}; antes ${doneBefore === null ? "sin datos" : `${doneBefore}%`}`}>
                        {points(done, doneBefore, "up")}
                    </Tile>
                    <Tile label="Días para atender" value={days ?? "–"} note={`Promedio desde el reporte; antes ${daysBefore ?? "sin datos"}`}>
                        {days !== null && daysBefore !== null && <Delta diff={Math.round((days - daysBefore) * 10)} good="down" text={days === daysBefore ? "igual" : `${Math.abs(Math.round((days - daysBefore) * 10) / 10)} días`} />}
                    </Tile>
                    <Tile label={supervisor ? "Tus tareas atrasadas hoy" : "Tareas atrasadas hoy"} value={overdue} note="De todas las incidencias, no sólo las del periodo" />
                </div>

                <TrendChart data={data} period={period} />

                <section className="panel">
                    <h2>{supervisor ? "Tu avance" : "Seguimiento por responsable"}</h2>
                    {data.byAssignee.length === 0 ? <p className="suave">No hay tareas asignadas en este periodo.</p> : (
                        <>
                            <div className="leyenda">
                                <span><i className="clave bien" />Realizadas</span>
                                <span><i className="clave neutro" />Pendientes en plazo</span>
                                <span><i className="clave mal" />Atrasadas</span>
                            </div>
                            <ul className="seguimiento">
                                {data.byAssignee.map((row) => {
                                    const onTime = row.pending - row.overdue;
                                    return (
                                        <li key={row.name} title={`${row.name}: ${row.done} realizadas, ${onTime} pendientes en plazo, ${row.overdue} atrasadas`}>
                                            <span className="nombre">{row.name}</span>
                                            <span className="chico"><strong>{percent(row.done, row.total)}%</strong> realizadas ({row.done} de {row.total}), <strong>{row.overdue}</strong> atrasadas</span>
                                            <span className="segmentada">
                                                {row.done > 0 && <i className="bien" style={{ flexGrow: row.done }} />}
                                                {onTime > 0 && <i className="neutro" style={{ flexGrow: onTime }} />}
                                                {row.overdue > 0 && <i className="mal" style={{ flexGrow: row.overdue }} />}
                                            </span>
                                        </li>
                                    );
                                })}
                            </ul>
                        </>
                    )}
                </section>

                <section className="panel">
                    <h2>A quién se le dio más seguimiento</h2>
                    <p className="chico suave" style={{ marginBottom: "0.75rem" }}>
                        Personas capacitadas o retroalimentadas en tareas realizadas del periodo, por la fecha en que se atendieron.
                        {supervisor ? " Sólo las que atendiste tú." : ""}
                    </p>
                    <SubjectBars rows={data.bySubject} before={period.before} />
                </section>

                <section>
                    <h2 className="encabezado-grupo">Ver por</h2>
                    <ul className="panel plano desgloses">
                        {isAll && (
                            <Disclosure icon={Layers} title="Áreas" summary={leader(data.byArea, "Sin incidencias")}>
                                <CompareBars rows={data.byArea} before={period.before} empty="Sin incidencias en este periodo." />
                            </Disclosure>
                        )}
                        <Disclosure icon={Building2} title="Clientes" summary={leader(data.byClient, "Ninguna incidencia con cliente")}>
                            <CompareBars rows={data.byClient} before={period.before} empty="Ninguna incidencia del periodo tiene cliente." />
                        </Disclosure>
                        <Disclosure icon={Tag} title="Qué está pasando" summary={leader(categories, "Sin incidencias")}>
                            <CompareBars rows={categories} before={period.before} empty="Sin incidencias en este periodo." />
                        </Disclosure>
                        <Disclosure icon={MapPin} title="Dónde ocurre" summary={leader(data.byDepartment, "Ninguna con departamento")}>
                            <CompareBars rows={data.byDepartment} before={period.before} empty="Ninguna incidencia del periodo tiene departamento." />
                        </Disclosure>
                        <Disclosure icon={MessageCircle} title="Grupos de WhatsApp" summary={leader(data.byChat, "Ninguna llegó por un grupo")}>
                            <CompareBars rows={data.byChat} before={period.before} empty="Ninguna llegó por un grupo." />
                        </Disclosure>
                        <Disclosure icon={ClipboardList} title="Acciones asignadas" summary={leader(data.byActionType, "Sin tareas en el periodo")}>
                            <PlainBars rows={data.byActionType} empty="No hay tareas en este periodo." />
                        </Disclosure>
                        <Disclosure icon={UserRound} title="Quién reporta más" summary={leader(data.byReporter, "Nadie identificado")}>
                            <PlainBars rows={data.byReporter} empty="Nadie identificado." />
                        </Disclosure>
                        <Disclosure icon={BadgeCheck} title="Calidad del reporte" summary={`${rightChat ?? 0}% en el grupo correcto, ${identified ?? 0}% dice quién reportó`}>
                            <ul className="medidores">
                                <li>
                                    <span className="nombre">Se reportó en el grupo correcto</span>
                                    <strong>{rightChat === null ? "–" : `${rightChat}%`}</strong>
                                    <span className="riel"><i style={{ width: `${rightChat ?? 0}%` }} /></span>
                                    <span className="chico suave">{current.incidents.wrongChat} de {total} llegaron a un grupo que no correspondía.</span>
                                </li>
                                <li>
                                    <span className="nombre">Se identifica quién reportó</span>
                                    <strong>{identified === null ? "–" : `${identified}%`}</strong>
                                    <span className="riel"><i style={{ width: `${identified ?? 0}%` }} /></span>
                                    <span className="chico suave">{current.incidents.unidentified} de {total} no dicen quién reportó.</span>
                                </li>
                            </ul>
                        </Disclosure>
                    </ul>
                </section>
            </div>
        </>
    );
}
