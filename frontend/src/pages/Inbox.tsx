import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { NavLink } from "react-router";
import { api } from "../api.ts";
import { ChooseArea } from "../components/AreaGate.tsx";
import {
    IncidentFields, TaskDrafts, newTaskDraft, readIncident, readTaskDrafts, taskDraftFrom, type IncidentFormValue, type TaskDraft,
} from "../components/IncidentForm.tsx";
import { Thread } from "../components/Media.tsx";
import { Confirm, Empty, Field, Folio, Icon, Loading, Modal, dismiss, toast } from "../components/ui.tsx";
import { fmtWhen, plural, toLocalInput } from "../format.ts";
import { useAction, useArea, useCatalogs, useSettings } from "../hooks.ts";
import type { Catalogs, Report } from "../types.ts";

const REFRESH = [["reports"], ["incidents"], ["tasks"]];

const snippet = (report: Report) => {
    const text = report.draft?.status === "ready" && report.draft.data?.incident.description
        ? report.draft.data.incident.description
        : report.messages.find((message) => message.text)?.text;
    const media = report.messages.filter((message) => message.hasMedia).length;
    return text ?? (media ? plural(media, "archivo sin texto", "archivos sin texto") : "Mensaje vacío");
};

/** Lo mejor que se tiene: la propuesta de la IA o, si aún no hay, lo que se deduce del texto. */
function formFrom(report: Report): IncidentFormValue {
    const suggestion = report.suggestion!;
    const data = report.draft?.status === "ready" ? report.draft.data : null;
    return {
        description: data?.incident.description || suggestion.description,
        reportedAt: suggestion.reportedAt,
        reportedAtLocal: toLocalInput(suggestion.reportedAt),
        correctChat: data?.incident.correctChat ?? true,
        reporter: data?.incident.reporter || suggestion.reporter,
        categoryId: data?.incident.categoryId ?? null,
        priority: data?.incident.priority ?? "media",
        clientIds: data?.incident.clientIds ?? suggestion.clientIds,
        departmentIds: data?.incident.departmentIds ?? [],
        chatIds: [],
        notes: "",
    };
}

function tasksFrom(report: Report, dueDays: number): TaskDraft[] {
    const data = report.draft?.status === "ready" ? report.draft.data : null;
    if (!data) return [newTaskDraft(dueDays)];
    return data.tasks.map(taskDraftFrom);
}

function AiBanner({ report, staleProposal, onRegenerate, onUseProposal, onReject, busy }: {
    report: Report;
    staleProposal: boolean;
    onRegenerate: () => void;
    onUseProposal: () => void;
    onReject: () => void;
    busy: boolean;
}) {
    const draft = report.draft;
    const regenerate = (
        <button className="boton chico" type="button" disabled={busy} onClick={onRegenerate}><Icon name="regenerar" /> Regenerar</button>
    );
    if (!draft || draft.status === "queued" || draft.status === "running") {
        return (
            <div className="ia-banda trabajando" role="status">
                <Icon name="chispa" />
                <span className="crece">La IA está llenando la incidencia y sus tareas…</span>
            </div>
        );
    }
    if (draft.status === "failed") {
        return (
            <div className="ia-banda error" role="alert">
                <Icon name="chispa" />
                <span className="crece">{draft.error}</span>
                {regenerate}
            </div>
        );
    }
    const data = draft.data!;
    if (!data.isIncident) {
        return (
            <div className="ia-banda ojo">
                <Icon name="chispa" />
                <span className="crece"><strong>La IA cree que esto no es una incidencia.</strong> {data.notIncidentReason}</span>
                <span className="fila">
                    {regenerate}
                    <button className="boton chico peligro" type="button" onClick={onReject}>Rechazar</button>
                </span>
            </div>
        );
    }
    return (
        <div className="ia-banda">
            <Icon name="chispa" />
            <span className="crece">
                <strong>Llenado por IA.</strong> {staleProposal ? "Hay una propuesta nueva; tus cambios siguen en el formulario." : data.rationale || "Revisa y aprueba, o edita lo que haga falta."}
            </span>
            <span className="fila">
                {staleProposal && <button className="boton chico principal" type="button" onClick={onUseProposal}>Usar propuesta</button>}
                {regenerate}
            </span>
        </div>
    );
}

/** Elige otros reportes del mismo grupo para volverlos uno solo. */
function JoinModal({ report, siblings, onClose, onJoined }: { report: Report; siblings: Report[]; onClose: () => void; onJoined: (id: number) => void }) {
    const [picked, setPicked] = useState<number[]>([]);
    const join = useAction(
        () => api.post<{ id: number }>("/reports/join", { ids: [report.id, ...picked] }),
        REFRESH,
        ({ id }) => {
            toast("Mensajes juntados en un solo reporte");
            dismiss(() => { onClose(); onJoined(id); });
        },
    );
    return (
        <Modal
            title="Juntar mensajes"
            onClose={onClose}
            footer={<button className="boton principal" type="button" disabled={picked.length === 0 || join.isPending} onClick={() => join.mutate(undefined)}>{picked.length ? `Juntar ${picked.length + 1} reportes` : "Juntar"}</button>}
        >
            <div className="pila junta">
                <p className="chico suave">Reportes pendientes de {report.chat.name} que son la misma incidencia. Si te equivocas, puedes separarlos después.</p>
                <ul className="lista panel plano juntar">
                    {siblings.map((sibling) => (
                        <li key={sibling.id}>
                            <label className="fila" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
                                <input type="checkbox" style={{ width: 20, height: 20, marginTop: 2 }} checked={picked.includes(sibling.id)} onChange={() => setPicked((current) => (current.includes(sibling.id) ? current.filter((id) => id !== sibling.id) : [...current, sibling.id]))} />
                                <span className="crece">
                                    <span className="fila entre"><strong>{sibling.senderName || "Sin nombre"}</strong><span className="chico suave">{fmtWhen(sibling.firstAt)}</span></span>
                                    <span className="corta">{snippet(sibling)}</span>
                                </span>
                            </label>
                        </li>
                    ))}
                </ul>
            </div>
        </Modal>
    );
}

/** Revisión de un reporte: lo que llegó al grupo y la decisión del admin. */
function Review({ report, siblings, catalogs, dueDays, onDone, onSelect }: { report: Report; siblings: Report[]; catalogs: Catalogs; dueDays: number; onDone: () => void; onSelect: (id: number) => void }) {
    const [form, setForm] = useState<IncidentFormValue>(() => formFrom(report));
    const [drafts, setDrafts] = useState<TaskDraft[]>(() => tasksFrom(report, dueDays));
    const [splitting, setSplitting] = useState(false);
    const [joining, setJoining] = useState(false);
    const [picked, setPicked] = useState<number[]>([]);
    const [rejecting, setRejecting] = useState(false);
    const [reason, setReason] = useState("");
    const [staleProposal, setStaleProposal] = useState(false);

    // La propuesta puede llegar con el formulario abierto: se aplica sola, salvo que ya lo hayas editado.
    const edited = useRef(false);
    const applied = useRef(report.draft?.status === "ready" ? report.draft.updatedAt : null);
    const regenerating = useRef(false);

    const useProposal = () => {
        setForm(formFrom(report));
        setDrafts(tasksFrom(report, dueDays));
        applied.current = report.draft?.updatedAt ?? null;
        edited.current = false;
        setStaleProposal(false);
    };

    useEffect(() => {
        if (report.draft?.status !== "ready" || report.draft.updatedAt === applied.current) return;
        if (edited.current && !regenerating.current) setStaleProposal(true);
        else useProposal();
        regenerating.current = false;
    }, [report.draft?.status, report.draft?.updatedAt]);

    const changeForm = (patch: Partial<IncidentFormValue>) => {
        edited.current = true;
        setForm((current) => ({ ...current, ...patch }));
    };
    const changeDrafts = (next: TaskDraft[]) => {
        edited.current = true;
        setDrafts(next);
    };

    const regenerate = useAction(() => api.post(`/reports/${report.id}/regenerate`), [["reports"]]);
    const approve = useAction(
        (body: unknown) => api.post<{ folioLabel: string }>(`/reports/${report.id}/approve`, body),
        REFRESH,
        ({ folioLabel }) => { toast(`Incidencia ${folioLabel} creada`); onDone(); },
    );
    const reject = useAction(() => api.post(`/reports/${report.id}/reject`, { reason }), REFRESH, () => { toast("Reporte rechazado"); onDone(); });
    const merge = useAction(
        (incidentId: number) => api.post<{ folio: string }>(`/reports/${report.id}/merge`, { incidentId }),
        REFRESH,
        ({ folio }) => { toast(`Unido a la incidencia ${folio}`); onDone(); },
    );
    const split = useAction(() => api.post(`/reports/${report.id}/split`, { messageIds: picked }), REFRESH, () => {
        toast("Mensajes separados en otro reporte");
        setSplitting(false);
        setPicked([]);
    });

    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        const incident = readIncident(form);
        if (typeof incident === "string") return toast(incident, true);
        const tasks = readTaskDrafts(drafts);
        if (typeof tasks === "string") return toast(tasks, true);
        approve.mutate({ ...incident, tasks });
    };

    return (
        <div className="pila">
            <section className="panel pila">
                <div className="fila entre">
                    <div>
                        <h2>{report.chat.name}</h2>
                        <p className="suave chico">
                            {report.senderName || "Sin nombre"}{report.senderPhone ? ` (+${report.senderPhone})` : ""}, {fmtWhen(report.firstAt).toLowerCase()}
                        </p>
                    </div>
                    {!splitting && (
                        <span className="fila">
                            <button className="boton chico" type="button" disabled={siblings.length === 0} title={siblings.length === 0 ? "No hay otros reportes pendientes de este grupo" : undefined} onClick={() => setJoining(true)}>Juntar mensajes</button>
                            {report.messages.length > 1 && <button className="boton chico" type="button" onClick={() => setSplitting(true)}>Separar mensajes</button>}
                        </span>
                    )}
                </div>

                {splitting && (
                    <div className="aviso fila entre">
                        <span>Marca los mensajes que son otra incidencia.</span>
                        <span className="fila">
                            <button className="boton chico" type="button" onClick={() => { setSplitting(false); setPicked([]); }}>Cancelar</button>
                            <button className="boton chico principal" type="button" disabled={picked.length === 0 || split.isPending} onClick={() => split.mutate(undefined)}>Separar {picked.length || ""}</button>
                        </span>
                    </div>
                )}

                <Thread
                    messages={report.messages}
                    selecting={splitting}
                    selected={picked}
                    onToggle={(id) => setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))}
                />

                {report.duplicates?.map((hint) => (
                    <div key={hint.reportId} className="aviso ambar pila junta">
                        <div>
                            <strong>Posible duplicado ({hint.reason}).</strong> {hint.senderName || "Alguien"} mandó algo igual a {hint.chatName}, {fmtWhen(hint.firstAt).toLowerCase()}.
                            {hint.preview && <div className="chico corta">“{hint.preview}”</div>}
                        </div>
                        {hint.incidentId && hint.folioLabel ? (
                            <div className="fila">
                                <Folio folio={hint.folioLabel} to={`/incidencias/${hint.incidentId}`} />
                                <button className="boton chico" type="button" disabled={merge.isPending} onClick={() => merge.mutate(hint.incidentId!)}>Unir a esta incidencia</button>
                            </div>
                        ) : (
                            <div className="chico">Ese otro reporte sigue por revisar. Aprueba uno de los dos y une el otro a su folio.</div>
                        )}
                    </div>
                ))}
            </section>

            <form className="panel pila" onSubmit={submit}>
                <h2>Datos de la incidencia</h2>
                {catalogs.ai && (
                    <AiBanner
                        report={report}
                        staleProposal={staleProposal}
                        busy={regenerate.isPending}
                        onRegenerate={() => { regenerating.current = true; setStaleProposal(false); regenerate.mutate(undefined); }}
                        onUseProposal={useProposal}
                        onReject={() => setRejecting(true)}
                    />
                )}
                <IncidentFields value={form} catalogs={catalogs} onChange={changeForm} />
                <h2>Tareas para supervisión</h2>
                <TaskDrafts drafts={drafts} onChange={changeDrafts} catalogs={catalogs} dueDays={dueDays} />
                <div className="fila fin">
                    <button className="boton peligro" type="button" onClick={() => setRejecting(true)}>Rechazar</button>
                    <button className="boton principal" disabled={approve.isPending}>Aprobar y crear incidencia</button>
                </div>
            </form>

            {joining && <JoinModal report={report} siblings={siblings} onClose={() => setJoining(false)} onJoined={onSelect} />}
            {rejecting && (
                <Confirm title="Rechazar reporte" action="Rechazar" danger busy={reject.isPending} onClose={() => setRejecting(false)} onConfirm={() => reject.mutate(undefined)}>
                    <div className="pila">
                        <p>No se creará ninguna incidencia. Podrás recuperarlo desde “Rechazados” durante 30 días.</p>
                        <Field label="Motivo" hint="Opcional.">
                            <input className="entrada" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Ej. No es una incidencia" />
                        </Field>
                    </div>
                </Confirm>
            )}
        </div>
    );
}

function Rejected({ onClose }: { onClose: () => void }) {
    const { data } = useQuery({ queryKey: ["reports", "rejected"], queryFn: () => api.get<Report[]>("/reports?status=rejected") });
    const restore = useAction((id: number) => api.post(`/reports/${id}/restore`), [["reports"]], () => toast("Reporte de vuelta en la bandeja"));
    return (
        <Modal title="Reportes rechazados" onClose={onClose} wide>
            {!data ? <Loading /> : data.length === 0 ? <Empty title="No hay reportes rechazados" /> : (
                <ul className="lista">
                    {data.map((report) => (
                        <li key={report.id} className="fila entre">
                            <div className="crece">
                                <strong>{report.chat.name}</strong> <span className="suave chico">{report.senderName}, {fmtWhen(report.firstAt).toLowerCase()}</span>
                                <div className="corta">{snippet(report)}</div>
                                {report.rejectReason && <div className="chico suave">Motivo: {report.rejectReason}</div>}
                            </div>
                            <button className="boton chico" type="button" disabled={restore.isPending} onClick={() => restore.mutate(report.id)}>Recuperar</button>
                        </li>
                    ))}
                </ul>
            )}
            <p className="chico suave" style={{ marginTop: "0.75rem" }}>Los reportes rechazados se borran solos a los 30 días, con sus fotos.</p>
        </Modal>
    );
}

/** En el teléfono, reportes y apelaciones comparten la pestaña Bandeja. */
export function InboxTabs({ requests }: { requests?: number }) {
    return (
        <nav className="pestanas solo-movil" aria-label="Bandeja">
            <NavLink to="/bandeja">Reportes</NavLink>
            <NavLink to="/apelaciones">Apelaciones{requests ? <span className="sello rojo">{requests}</span> : null}</NavLink>
        </nav>
    );
}

function InboxBody() {
    const { data: reports } = useQuery({ queryKey: ["reports", "pending"], queryFn: () => api.get<Report[]>("/reports") });
    const { data: count } = useQuery({ queryKey: ["requests", "count"], queryFn: () => api.get<{ pending: number }>("/requests/count") });
    const { data: catalogs } = useCatalogs();
    const { data: settings } = useSettings();
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const [checked, setChecked] = useState<number[]>([]);
    const [showRejected, setShowRejected] = useState(false);
    const [confirmMany, setConfirmMany] = useState(false);

    const selected = reports?.find((report) => report.id === selectedId) ?? null;
    const isWide = () => window.matchMedia("(min-width: 900px)").matches;

    // En pantalla grande siempre hay un reporte abierto; en el teléfono se elige de la lista.
    useEffect(() => {
        if (reports && !selected && isWide()) setSelectedId(reports[0]?.id ?? null);
    }, [reports, selected]);

    const rejectMany = useAction(() => api.post("/reports/reject-many", { ids: checked }), [["reports"]], () => {
        toast(`${plural(checked.length, "reporte rechazado", "reportes rechazados")}`);
        setChecked([]);
        setConfirmMany(false);
    });
    const joinMany = useAction(() => api.post<{ id: number }>("/reports/join", { ids: checked }), [["reports"]], ({ id }) => {
        toast("Mensajes juntados en un solo reporte");
        setChecked([]);
        setSelectedId(id);
    });
    const simulate = useAction(() => api.post<{ from: string }>("/demo/report"), [["reports"]], ({ from }) => toast(`Llegó un reporte de ${from}`));

    if (!reports || !catalogs || !settings) return <Loading />;

    const next = () => {
        const index = reports.findIndex((report) => report.id === selectedId);
        const following = reports[index + 1] ?? reports[index - 1];
        setSelectedId(isWide() ? following?.id ?? null : null);
        window.scrollTo({ top: 0 });
    };

    const askJoin = () => {
        const chosen = reports.filter((report) => checked.includes(report.id));
        if (new Set(chosen.map((report) => report.chat.id)).size > 1) return toast("Sólo se pueden juntar reportes del mismo grupo", true);
        joinMany.mutate(undefined);
    };

    const list = (
        <section className="panel plano reportes" aria-label="Reportes por revisar">
            {reports.map((report) => (
                <div key={report.id} className="fila" style={{ gap: 0, flexWrap: "nowrap" }}>
                    <input type="checkbox" aria-label="Marcar reporte" style={{ margin: "0 0 0 0.75rem", width: 20, height: 20 }} checked={checked.includes(report.id)} onChange={() => setChecked((current) => (current.includes(report.id) ? current.filter((id) => id !== report.id) : [...current, report.id]))} />
                    <button className="reporte crece" type="button" aria-current={report.id === selectedId} onClick={() => { setSelectedId(report.id); if (!isWide()) window.scrollTo({ top: 0 }); }}>
                        <span className="renglon">
                            <strong>{report.senderName || "Sin nombre"}</strong>
                            <span className="chico suave">{fmtWhen(report.firstAt)}</span>
                        </span>
                        <span className="chico suave">{report.chat.name}</span>
                        <span className="corta">{snippet(report)}</span>
                        <span className="fila" style={{ gap: "0.25rem" }}>
                            {catalogs.ai && report.draft?.status === "ready" && report.draft.data?.isIncident && <span className="sello"><Icon name="chispa" />Lista para aprobar</span>}
                            {catalogs.ai && report.draft?.status === "ready" && report.draft.data && !report.draft.data.isIncident && <span className="sello gris">No parece incidencia</span>}
                            {catalogs.ai && (report.draft?.status === "running" || report.draft?.status === "queued") && <span className="sello gris">Generando…</span>}
                            {Boolean(report.duplicates?.length) && <span className="sello ambar">Posible duplicado</span>}
                        </span>
                    </button>
                </div>
            ))}
        </section>
    );

    return (
        <>
            <div className="titulo">
                <div>
                    <h1>Bandeja</h1>
                    <p className="suave">{reports.length ? `${plural(reports.length, "reporte", "reportes")} de WhatsApp por revisar` : "Reportes de WhatsApp por revisar"}</p>
                </div>
                <div className="fila">
                    {checked.length > 1 && <button className="boton" type="button" disabled={joinMany.isPending} onClick={askJoin}>Juntar {checked.length}</button>}
                    {checked.length > 0 && <button className="boton peligro" type="button" onClick={() => setConfirmMany(true)}>Rechazar {checked.length}</button>}
                    {catalogs.demo && <button className="boton" type="button" disabled={simulate.isPending} onClick={() => simulate.mutate(undefined)}><Icon name="whatsapp" /> Simular reporte</button>}
                    <button className="boton" type="button" onClick={() => setShowRejected(true)}>Rechazados</button>
                </div>
            </div>
            <InboxTabs requests={count?.pending} />

            {reports.length === 0 ? (
                <div className="panel"><Empty title="Todo revisado">Cuando alguien reporte en un grupo de esta área, aparecerá aquí para que lo apruebes o lo rechaces.</Empty></div>
            ) : (
                <div className="bandeja">
                    <div className={selected ? "oculto-movil" : ""}>{list}</div>
                    {selected && (
                        <div>
                            <button className="boton texto solo-movil" type="button" onClick={() => setSelectedId(null)} style={{ marginBottom: "0.5rem" }}><Icon name="atras" /> Todos los reportes</button>
                            <Review
                                key={selected.id}
                                report={selected}
                                siblings={reports.filter((report) => report.id !== selected.id && report.chat.id === selected.chat.id)}
                                catalogs={catalogs}
                                dueDays={settings.taskDueDays}
                                onDone={next}
                                onSelect={setSelectedId}
                            />
                        </div>
                    )}
                </div>
            )}

            {showRejected && <Rejected onClose={() => setShowRejected(false)} />}
            {confirmMany && (
                <Confirm title="Rechazar reportes marcados" action={`Rechazar ${checked.length}`} danger busy={rejectMany.isPending} onClose={() => setConfirmMany(false)} onConfirm={() => rejectMany.mutate(undefined)}>
                    <p>Se rechazarán {plural(checked.length, "reporte", "reportes")} sin crear incidencias. Podrás recuperarlos desde “Rechazados” durante 30 días.</p>
                </Confirm>
            )}
        </>
    );
}

export function Inbox() {
    const { isAll } = useArea();
    if (isAll) return <><div className="titulo"><h1>Bandeja</h1></div><ChooseArea what="su bandeja" /></>;
    return <InboxBody />;
}
