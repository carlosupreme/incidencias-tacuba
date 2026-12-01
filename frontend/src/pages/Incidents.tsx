import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, query } from "../api.ts";
import { Empty, Folio, Icon, Loading, PriorityBadge, StatusBadge, names } from "../components/ui.tsx";
import { addDays, fmtDateTime } from "../format.ts";
import { useArea, useCatalogs, useUser } from "../hooks.ts";
import type { IncidentPage } from "../types.ts";

const FILTERS = ["buscar", "estado", "prioridad", "cliente", "departamento", "categoria", "grupo", "desde", "hasta"] as const;

export function Incidents() {
    const navigate = useNavigate();
    const user = useUser();
    const { isAll } = useArea();
    const [params, setParams] = useSearchParams();
    const { data: catalogs } = useCatalogs();
    const get = (key: string) => params.get(key) ?? "";
    const page = Number(get("pagina")) || 1;
    const [search, setSearch] = useState(get("buscar"));

    const set = (key: string, value: string) => {
        const next = new URLSearchParams(params);
        if (value) next.set(key, value); else next.delete(key);
        if (key !== "pagina") next.delete("pagina");
        setParams(next, { replace: true });
    };

    // La búsqueda espera a que se deje de teclear.
    useEffect(() => {
        const timer = setTimeout(() => { if (search !== get("buscar")) set("buscar", search); }, 300);
        return () => clearTimeout(timer);
    }, [search]);

    const filters = {
        search: get("buscar"), status: get("estado"), priority: get("prioridad"), clientId: get("cliente"), departmentId: get("departamento"),
        categoryId: get("categoria"), chatId: get("grupo"),
        from: get("desde") ? new Date(`${get("desde")}T00:00`).toISOString() : "",
        to: get("hasta") ? new Date(`${addDays(get("hasta"), 1)}T00:00`).toISOString() : "",
        page,
    };
    const { data } = useQuery({ queryKey: ["incidents", "list", filters], queryFn: () => api.get<IncidentPage>(`/incidents${query(filters)}`), placeholderData: keepPreviousData });

    const filtered = FILTERS.some((key) => get(key));
    const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
    const select = (key: string, label: string, options: { id: number | string; name: string }[], all: string) => (
        <select className="entrada" aria-label={label} value={get(key)} onChange={(event) => set(key, event.target.value)}>
            <option value="">{all}</option>
            {options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
    );

    return (
        <>
            <div className="titulo">
                <div>
                    <h1>Incidencias</h1>
                    {data && <p className="suave">{data.total} {filtered ? "con estos filtros" : "en la bitácora"}</p>}
                </div>
                {user.role === "admin" && !isAll && <Link className="boton principal" to="/incidencias/nueva"><Icon name="mas" /> Nueva incidencia</Link>}
            </div>

            <div className="panel pila junta" style={{ marginBottom: "1rem" }}>
                <input className="entrada" type="search" placeholder="Buscar por folio, texto o quién reportó" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Buscar" />
                <div className="rejilla tres">
                    {select("estado", "Estado", [{ id: "abierta", name: "Abiertas" }, { id: "sin-tareas", name: "Sin tareas asignadas" }, { id: "atendida", name: "Atendidas" }, { id: "cancelada", name: "Canceladas" }], "Cualquier estado")}
                    {select("prioridad", "Prioridad", [{ id: "alta", name: "Alta" }, { id: "media", name: "Media" }, { id: "baja", name: "Baja" }], "Cualquier prioridad")}
                    {select("categoria", "Categoría", catalogs?.categories ?? [], "Cualquier categoría")}
                    {select("cliente", "Cliente", catalogs?.clients ?? [], "Cualquier cliente")}
                    {select("departamento", "Departamento", catalogs?.departments ?? [], "Cualquier departamento")}
                    {select("grupo", "Grupo", catalogs?.chats ?? [], "Cualquier grupo")}
                </div>
                <div className="fila">
                    <label className="fila chico">Del <input className="entrada" style={{ width: "auto" }} type="date" value={get("desde")} onChange={(event) => set("desde", event.target.value)} /></label>
                    <label className="fila chico">al <input className="entrada" style={{ width: "auto" }} type="date" value={get("hasta")} onChange={(event) => set("hasta", event.target.value)} /></label>
                    {filtered && <button className="boton texto chico" type="button" onClick={() => { setSearch(""); setParams({}, { replace: true }); }}>Quitar filtros</button>}
                </div>
            </div>

            {!data ? <Loading /> : data.items.length === 0 ? (
                <div className="panel"><Empty title={filtered ? "Ninguna incidencia coincide" : "La bitácora está vacía"}>{filtered ? "Prueba con menos filtros." : user.role === "admin" ? "Aprueba un reporte de la bandeja o registra una incidencia." : "Aquí verás las incidencias de tus tareas."}</Empty></div>
            ) : (
                <>
                    <div className="panel plano oculto-movil">
                        <table className="tabla">
                            <thead><tr><th>Folio</th><th>Incidencia</th><th>Cliente</th><th>Departamento</th><th>Reportada</th><th>Estado</th></tr></thead>
                            <tbody>
                                {data.items.map((incident) => (
                                    <tr key={incident.id} className="enlace" onClick={() => navigate(`/incidencias/${incident.id}`)}>
                                        <td><Folio folio={incident.folioLabel} to={`/incidencias/${incident.id}`} cancelled={incident.status === "cancelada"} /></td>
                                        <td style={{ maxWidth: "26rem" }}>
                                            <div className="corta">{incident.description}</div>
                                            <div className="chico suave">{incident.reporter !== "N/A" ? `Reportó ${incident.reporter}` : "Sin identificar quién reportó"}{incident.mediaCount ? `, ${incident.mediaCount} fotos o videos` : ""}</div>
                                        </td>
                                        <td>{names(incident.clients)}</td>
                                        <td>{names(incident.departments)}</td>
                                        <td style={{ whiteSpace: "nowrap" }}>{fmtDateTime(incident.reportedAt)}</td>
                                        <td><div className="pila junta" style={{ justifyItems: "start" }}><StatusBadge incident={incident} />{incident.priority === "alta" && <PriorityBadge priority="alta" />}</div></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <ul className="lista panel plano solo-movil">
                        {data.items.map((incident) => (
                            <li key={incident.id} onClick={() => navigate(`/incidencias/${incident.id}`)}>
                                <div className="fila"><Folio folio={incident.folioLabel} to={`/incidencias/${incident.id}`} cancelled={incident.status === "cancelada"} /><StatusBadge incident={incident} />{incident.priority === "alta" && <PriorityBadge priority="alta" />}</div>
                                <div className="corta" style={{ margin: "0.375rem 0 0.125rem" }}>{incident.description}</div>
                                <div className="chico suave">{names(incident.clients, "Sin cliente")}, {fmtDateTime(incident.reportedAt)}</div>
                            </li>
                        ))}
                    </ul>
                    {pages > 1 && (
                        <div className="fila fin" style={{ marginTop: "1rem" }}>
                            <button className="boton chico" type="button" disabled={page <= 1} onClick={() => set("pagina", String(page - 1))}><Icon name="atras" /> Anteriores</button>
                            <span className="chico">Página {page} de {pages}</span>
                            <button className="boton chico" type="button" disabled={page >= pages} onClick={() => set("pagina", String(page + 1))}>Siguientes <Icon name="adelante" /></button>
                        </div>
                    )}
                </>
            )}
        </>
    );
}
