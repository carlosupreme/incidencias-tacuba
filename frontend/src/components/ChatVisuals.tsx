import * as m from "motion/react-m";
import { useEnter } from "./chatMotion.ts";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { useState } from "react";
import { fmtWhen } from "../format.ts";
import type { BarsVisual, DeltaCell, LineVisual, StackVisual, TableCell, TableVisual, Visual } from "../types.ts";
import { niceScale, useWidth } from "./chartKit.ts";

/** Cambio con flecha (hacia dónde) y color (si es bueno o malo): nunca sólo color. */
function DeltaChip({ cell }: { cell: DeltaCell }) {
    const Glyph = cell.delta > 0 ? ArrowUp : cell.delta < 0 ? ArrowDown : Minus;
    return <span className={`delta ${cell.tone}`}><Glyph aria-hidden="true" />{cell.text}</span>;
}

function barDelta(value: number, previous: number, good: BarsVisual["good"]): DeltaCell {
    const delta = value - previous;
    const tone = delta === 0 || good === "neutral" ? "igual" : delta > 0 === (good === "up") ? "bien" : "mal";
    return { delta, tone, text: delta === 0 ? "igual" : previous === 0 ? "nuevo" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)}` };
}

/** La misma información en tabla: una gráfica nunca es la única forma de leer un dato. */
function DataTwin({ headers, rows }: { headers: string[]; rows: (string | number)[][] }) {
    return (
        <details className="tabla-datos">
            <summary>Ver como tabla</summary>
            <div className="tabla-visual">
                <table>
                    <thead><tr>{headers.map((header, index) => <th key={header} className={index ? "num" : ""}>{header}</th>)}</tr></thead>
                    <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column} className={column ? "num" : ""}>{cell}</td>)}</tr>)}</tbody>
                </table>
            </div>
        </details>
    );
}

function Bars({ visual }: { visual: BarsVisual }) {
    const compare = visual.previousLabel !== null;
    const max = Math.max(1, ...visual.rows.flatMap((row) => [row.value, row.previous ?? 0]));
    const width = (value: number) => `${(value / max) * 100}%`;
    return (
        <>
            {compare && (
                <div className="leyenda">
                    <span><i className="clave barra" />{visual.currentLabel}</span>
                    <span><i className="clave barra previa" />{visual.previousLabel}</span>
                </div>
            )}
            <ul className={`barras-chat${compare ? " doble" : ""}`}>
                {visual.rows.map((row) => (
                    <li key={row.label} title={compare ? `${row.label}: ${row.value} (${visual.currentLabel}), ${row.previous} (${visual.previousLabel})` : `${row.label}: ${row.value}`}>
                        <span className="cabeza">
                            <span className="nombre">{row.label}</span>
                            {compare ? <DeltaChip cell={barDelta(row.value, row.previous ?? 0, visual.good)} /> : <strong>{row.value}</strong>}
                        </span>
                        {compare ? (
                            <>
                                <span className="fila-barra"><span className="pista"><i style={{ width: width(row.value) }} /></span><strong>{row.value}</strong></span>
                                <span className="fila-barra previa"><span className="pista"><i style={{ width: width(row.previous ?? 0) }} /></span><span>{row.previous}</span></span>
                            </>
                        ) : (
                            <span className="fila-barra"><span className="pista"><i style={{ width: width(row.value) }} /></span></span>
                        )}
                    </li>
                ))}
            </ul>
            {visual.hidden > 0 && <p className="chico suave">Y {visual.hidden} más con menos {visual.unit}.</p>}
            <DataTwin
                headers={compare ? [visual.dimensionLabel, visual.currentLabel, visual.previousLabel!] : [visual.dimensionLabel, visual.unit]}
                rows={visual.rows.map((row) => (compare ? [row.label, row.value, row.previous ?? 0] : [row.label, row.value]))}
            />
        </>
    );
}

function Line({ visual }: { visual: LineVisual }) {
    const [ref, width] = useWidth<HTMLDivElement>();
    const [hover, setHover] = useState<number | null>(null);
    const compare = visual.previousLabel !== null;
    const count = visual.points.length;
    const H = 216;
    const margin = { left: 32, right: 34, top: 12, bottom: 24 };
    const plot = Math.max(width - margin.left - margin.right, 10);
    const { top, ticks } = niceScale(Math.max(1, ...visual.points.flatMap((point) => [point.value, point.previous ?? 0])));
    const x = (index: number) => margin.left + (count > 1 ? (index * plot) / (count - 1) : plot / 2);
    const y = (value: number) => margin.top + (1 - value / top) * (H - margin.top - margin.bottom);
    const path = (values: (number | null)[]) => values.flatMap((value, index) => (value === null ? [] : [`${index ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`])).join(" ");
    const current = visual.points.map((point) => point.value);
    const previous = visual.points.map((point) => point.previous);
    const last = count - 1;
    const base = y(0);
    const labelIndexes = [...new Set([0, Math.floor(last / 2), last])];
    const pick = (clientX: number, box: DOMRect) => setHover(Math.max(0, Math.min(last, Math.round(((clientX - box.left - margin.left) / plot) * last))));
    const focus = hover === null ? null : Math.min(hover, last);
    const lastPrevious = previous[last];
    const showPreviousEnd = compare && lastPrevious !== null && Math.abs(y(lastPrevious!) - y(current[last]!)) > 15;

    return (
        <>
            {compare && (
                <div className="leyenda">
                    <span><i className="clave actual" />{visual.currentLabel}</span>
                    <span><i className="clave antes" />{visual.previousLabel}</span>
                </div>
            )}
            <div className="tendencia" ref={ref}>
                {width > 0 && (
                    <svg
                        width={width}
                        height={H}
                        role="img"
                        tabIndex={0}
                        aria-label={`${visual.title}. Último valor: ${current[last]} ${visual.unit}. Usa las flechas para recorrer los valores.`}
                        onPointerMove={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
                        onPointerDown={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
                        onPointerLeave={() => setHover(null)}
                        onBlur={() => setHover(null)}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowRight") setHover((index) => Math.min(last, (index ?? -1) + 1));
                            else if (event.key === "ArrowLeft") setHover((index) => Math.max(0, (index ?? count) - 1));
                            else if (event.key === "Escape") setHover(null);
                            else return;
                            event.preventDefault();
                        }}
                    >
                        {ticks.map((tick) => (
                            <g key={tick}>
                                <line className="rejilla-y" x1={margin.left} x2={width - margin.right} y1={y(tick)} y2={y(tick)} />
                                <text className="eje" x={margin.left - 7} y={y(tick)} dy="0.32em" textAnchor="end">{tick}</text>
                            </g>
                        ))}
                        {labelIndexes.map((index) => (
                            <text key={index} className="eje" x={x(index)} y={H - 5} textAnchor={index === 0 ? "start" : index === last ? "end" : "middle"}>{visual.points[index]!.label}</text>
                        ))}
                        {compare && <path className="linea antes" d={path(previous)} />}
                        {count > 1 && <path className="area" d={`${path(current)} L${x(last).toFixed(1)},${base} L${x(0).toFixed(1)},${base} Z`} />}
                        <path className="linea actual" d={path(current)} />
                        {showPreviousEnd && <circle className="punto antes" cx={x(last)} cy={y(lastPrevious!)} r={4} />}
                        <circle className="punto actual" cx={x(last)} cy={y(current[last]!)} r={4.5} />
                        {showPreviousEnd && <text className="fin" x={x(last) + 8} y={y(lastPrevious!)} dy="0.32em">{lastPrevious}</text>}
                        <text className="fin fuerte" x={x(last) + 8} y={y(current[last]!)} dy="0.32em">{current[last]}</text>
                        {focus !== null && (
                            <g>
                                <line className="cursor" x1={x(focus)} x2={x(focus)} y1={margin.top} y2={base} />
                                {compare && previous[focus] !== null && <circle className="punto antes" cx={x(focus)} cy={y(previous[focus]!)} r={4} />}
                                <circle className="punto actual" cx={x(focus)} cy={y(current[focus]!)} r={4.5} />
                            </g>
                        )}
                    </svg>
                )}
                {focus !== null && (
                    <div className={`globo-dato${x(focus) > width / 2 ? " izquierda" : ""}`} style={{ left: x(focus) }} role="status">
                        <div><i className="clave actual" /><strong>{current[focus]}</strong> {visual.unit}<span>{visual.points[focus]!.label}</span></div>
                        {compare && previous[focus] !== null && <div><i className="clave antes" /><strong>{previous[focus]}</strong> {visual.unit}<span>{visual.points[focus]!.previousLabel}</span></div>}
                    </div>
                )}
            </div>
            {visual.note && <p className="chico suave">{visual.note}</p>}
            <DataTwin
                headers={compare ? ["Periodo", visual.currentLabel, visual.previousLabel!] : ["Periodo", visual.unit]}
                rows={visual.points.map((point) => (compare ? [point.label, point.value, point.previous ?? "–"] : [point.label, point.value]))}
            />
        </>
    );
}

function Stack({ visual }: { visual: StackVisual }) {
    return (
        <>
            <div className="leyenda">
                <span><i className="clave bien" />Realizadas</span>
                <span><i className="clave neutro" />Pendientes en plazo</span>
                <span><i className="clave mal" />Atrasadas</span>
            </div>
            <ul className="seguimiento">
                {visual.rows.map((row) => (
                    <li key={row.label} title={`${row.label}: ${row.done} realizadas, ${row.open} en plazo, ${row.overdue} atrasadas`}>
                        <span className="nombre">{row.label}</span>
                        <span className="chico"><strong>{row.total ? Math.round((row.done / row.total) * 100) : 0}%</strong> realizadas, <strong>{row.overdue}</strong> atrasadas</span>
                        <span className="segmentada">
                            {row.done > 0 && <i className="bien" style={{ flexGrow: row.done }} />}
                            {row.open > 0 && <i className="neutro" style={{ flexGrow: row.open }} />}
                            {row.overdue > 0 && <i className="mal" style={{ flexGrow: row.overdue }} />}
                        </span>
                    </li>
                ))}
            </ul>
            <DataTwin headers={["Responsable", "Realizadas", "En plazo", "Atrasadas", "Total"]} rows={visual.rows.map((row) => [row.label, row.done, row.open, row.overdue, row.total])} />
        </>
    );
}

const renderCell = (cell: TableCell | undefined) => (typeof cell === "object" ? <DeltaChip cell={cell} /> : cell ?? "–");

function Table({ visual }: { visual: TableVisual }) {
    return (
        <>
            <div className="tabla-visual" tabIndex={0} role="region" aria-label={visual.title}>
                <table>
                    <thead><tr>{visual.columns.map((column) => <th key={column.key} className={column.numeric ? "num" : ""}>{column.label}</th>)}</tr></thead>
                    <tbody>
                        {visual.rows.map((row, index) => (
                            <tr key={index}>{visual.columns.map((column) => <td key={column.key} className={column.numeric ? "num" : ""}>{renderCell(row[column.key])}</td>)}</tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {visual.hidden > 0 && <p className="chico suave">Y {visual.hidden === 1 ? "1 fila más" : `${visual.hidden} filas más`}.</p>}
        </>
    );
}

export function VisualCard({ visual, fresh = false }: { visual: Visual; fresh?: boolean }) {
    const enter = useEnter();
    return (
        <m.figure className="visual" {...enter("card", fresh)}>
            <figcaption>
                <h3>{visual.title}</h3>
                <p className="chico suave">{visual.subtitle}</p>
            </figcaption>
            {visual.kind === "bars" && <Bars visual={visual} />}
            {visual.kind === "line" && <Line visual={visual} />}
            {visual.kind === "stack" && <Stack visual={visual} />}
            {visual.kind === "table" && <Table visual={visual} />}
            <p className="visual-fecha">Datos de {fmtWhen(visual.generatedAt).toLowerCase()}</p>
        </m.figure>
    );
}
