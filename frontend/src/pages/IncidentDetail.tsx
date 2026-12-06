import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError, api } from "../api.ts";
import { IncidentFields, readIncident, type IncidentFormValue } from "../components/IncidentForm.tsx";
import { Gallery, Thread } from "../components/Media.tsx";
import { AppealModal, CompleteTaskModal, CorrectModal, TaskFormModal } from "../components/TaskDialogs.tsx";
import { PendingBadge, PendingNote, usePendingOp } from "../components/Offline.tsx";
import { RequestNote } from "./Tasks.tsx";
import { Confirm, Empty, Field, Folio, Icon, Loading, Modal, PriorityBadge, StatusBadge, dismiss, names, toast } from "../components/ui.tsx";
import { fmtDateTime, fmtDay, fmtDue, fmtWhen, toLocalInput } from "../format.ts";
import { useAction, useArea, useCatalogs, useUser } from "../hooks.ts";
import type { IncidentDetail, Task } from "../types.ts";

const REFRESH = [["incidents"], ["tasks"]];
const SOURCE = { whatsapp: "WhatsApp", manual: "Registro manual", excel: "Bitácora en Excel" };

function EditModal({ incident, onClose }: { incident: IncidentDetail; onClose: () => void }) {
    const { data: catalogs } = useCatalogs();
    const [form, setForm] = useState<IncidentFormValue>({
        description: incident.description, reportedAt: incident.reportedAt, reportedAtLocal: toLocalInput(incident.reportedAt),
        correctChat: incident.correctChat, reporter: incident.reporter, categoryId: incident.category?.id ?? null, priority: incident.priority,
        clientIds: incident.clients.map((c) => c.id), departmentIds: incident.departments.map((d) => d.id), chatIds: incident.chats.map((c) => c.id), notes: incident.notes,
    });
    const save = useAction((body: unknown) => api.patch(`/incidents/${incident.id}`, body), REFRESH, () => { toast("Incidencia guardada"); dismiss(onClose); });
    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        const input = readIncident(form);
        if (typeof input === "string") return toast(input, true);
        save.mutate(input);
    };
    return (
        <Modal title={`Editar incidencia ${incident.folioLabel}`} onClose={onClose} wide footer={<><button className="boton principal" form="editar" disabled={save.isPending}>Guardar incidencia</button></>}>
            <form id="editar" onSubmit={submit}>
                {catalogs ? <IncidentFields value={form} catalogs={catalogs} withChats withNotes onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} /> : <Loading />}
            </form>
        </Modal>
    );
}

function TaskRow({ task, incidentId, admin, mine, canWrite }: { task: Task; incidentId: number; admin: boolean; mine: boolean; canWrite: boolean }) {
    const [dialog, setDialog] = useState<"complete" | "edit" | "delete" | "appeal" | "correct" | null>(null);
    const reopen = useAction(() => api.post(`/tasks/${task.id}/reopen`), REFRESH, () => toast("Tarea reabierta"));
    const remove = useAction(() => api.delete(`/tasks/${task.id}`), REFRESH, () => { toast("Tarea eliminada"); setDialog(null); });
    const due = fmtDue(task.dueDate);
    const done = task.status === "realizada";
    const pending = usePendingOp(task);

    return (
        <li className="pila junta">
            <div className="fila">
                <strong>{task.actionType.name}</strong>
                <span className="suave chico">{task.assignee.name}</span>
                <span className="crece" />
                {pending
                    ? <PendingBadge op={pending} />
                    : done
                    ? <span className="sello verde">Realizada{task.doneDate ? ` el ${fmtDay(task.doneDate)}` : ""}</span>
                    : task.openRequest
                        ? <span className="sello ambar">{task.openRequest.kind === "appeal" ? "En apelación" : "En corrección"}</span>
                        : <span className={`sello ${due.late ? "rojo" : "gris"}`}>{due.text}</span>}
            </div>
            <div className="pre">{task.topic}</div>
            {done && <div className="chico"><strong>Se atendió a:</strong> {task.subjectNames.join(", ") || task.subjects || "sin registrar"}{task.notes ? `. ${task.notes}` : ""}</div>}
            {!done && task.subjects && <div className="chico suave">Sujetos anotados: {task.subjects}</div>}
            <RequestNote task={task} />
            {pending && <PendingNote op={pending} />}
            {canWrite && !pending && (
                <div className="fila">
                    {task.status === "pendiente" && (admin || mine) && <button className="boton chico principal" type="button" onClick={() => setDialog("complete")}>Registrar seguimiento</button>}
                    {task.status === "pendiente" && mine && !admin && <button className="boton chico" type="button" onClick={() => setDialog("correct")}><Icon name="corregir" /> Corregir</button>}
                    {task.status === "pendiente" && mine && !admin && task.canAppeal && <button className="boton chico peligro" type="button" onClick={() => setDialog("appeal")}><Icon name="apelar" /> Apelar</button>}
                    {admin && task.openRequest && <Link className="boton chico principal" to="/apelaciones">Resolver en Apelaciones</Link>}
                    {admin && done && <button className="boton chico" type="button" disabled={reopen.isPending} onClick={() => reopen.mutate(undefined)}>Reabrir</button>}
                    {admin && !task.openRequest && <button className="boton chico" type="button" onClick={() => setDialog("edit")}>Editar</button>}
                    {admin && <button className="boton chico peligro" type="button" onClick={() => setDialog("delete")}>Eliminar</button>}
                </div>
            )}
            {dialog === "complete" && <CompleteTaskModal task={task} onClose={() => setDialog(null)} />}
            {dialog === "appeal" && <AppealModal task={task} onClose={() => setDialog(null)} />}
            {dialog === "correct" && <CorrectModal task={task} onClose={() => setDialog(null)} />}
            {dialog === "edit" && <TaskFormModal incidentId={incidentId} task={task} onClose={() => setDialog(null)} />}
            {dialog === "delete" && (
                <Confirm title="Eliminar tarea" action="Eliminar tarea" danger busy={remove.isPending} onClose={() => setDialog(null)} onConfirm={() => remove.mutate(undefined)}>
                    <p>Se eliminará “{task.topic.slice(0, 120)}”. Quedará anotado en el historial de la incidencia.</p>
                </Confirm>
            )}
        </li>
    );
}

export function IncidentDetailPage() {
    const user = useUser();
    const { isAll, select } = useArea();
    // En "Todas las áreas" sólo se consulta: para editar se entra al área.
    const admin = user.role === "admin";
    const canEdit = admin && !isAll;
    const navigate = useNavigate();
    const id = Number(useParams().id);
    const { data: incident, error } = useQuery({ queryKey: ["incidents", "detail", id], queryFn: () => api.get<IncidentDetail>(`/incidents/${id}`), retry: false });
    const [dialog, setDialog] = useState<"edit" | "task" | "cancel" | null>(null);
    const [reason, setReason] = useState("");

    const cancel = useAction(() => api.post(`/incidents/${id}/cancel`, { reason }), REFRESH, () => { toast("Incidencia cancelada"); setDialog(null); });
    const reactivate = useAction(() => api.post(`/incidents/${id}/reactivate`), REFRESH, () => toast("Incidencia reactivada"));

    if (error) {
        const denied = error instanceof ApiError && error.status === 403;
        return <div className="panel"><Empty title={denied ? "Esta incidencia no tiene tareas tuyas" : "No encontramos esa incidencia"}><Link to="/">Volver al inicio</Link></Empty></div>;
    }
    if (!incident) return <Loading />;

    const messages = incident.reports.flatMap((report) => report.messages);
    const cancelled = incident.status === "cancelada";

    return (
        <>
            <button className="boton texto" type="button" onClick={() => navigate(-1)}><Icon name="atras" /> Volver</button>
            <div className="titulo" style={{ alignItems: "center" }}>
                <div className="fila">
                    <Folio folio={incident.folioLabel} big cancelled={cancelled} />
                    <StatusBadge incident={incident} />
                    <PriorityBadge priority={incident.priority} />
                </div>
                {admin && isAll && <button className="boton" type="button" onClick={() => select(incident.area.id)}>Entrar a {incident.area.name} para editar</button>}
                {canEdit && (
                    <div className="fila">
                        <button className="boton" type="button" onClick={() => setDialog("edit")}>Editar</button>
                        {cancelled
                            ? <button className="boton" type="button" disabled={reactivate.isPending} onClick={() => reactivate.mutate(undefined)}>Reactivar</button>
                            : <button className="boton peligro" type="button" onClick={() => setDialog("cancel")}>Cancelar incidencia</button>}
                    </div>
                )}
            </div>

            <div className="dos-columnas">
                <div className="pila">
                    <section className="panel pila">
                        <p className="pre" style={{ fontSize: "1.125rem" }}>{incident.description}</p>
                        <Gallery messages={messages} />
                        <dl className="datos">
                            <dt>Área</dt><dd>{incident.area.name}</dd>
                            <dt>Reportada</dt><dd>{fmtDateTime(incident.reportedAt)}</dd>
                            <dt>Reportó</dt><dd>{incident.reporter}</dd>
                            <dt>Cliente</dt><dd>{names(incident.clients, "Sin cliente (interno)")}</dd>
                            <dt>Departamento</dt><dd>{names(incident.departments)}</dd>
                            <dt>Categoría</dt><dd>{incident.category?.name ?? "Sin categoría"}</dd>
                            <dt>Grupo</dt><dd>{names(incident.chats)}{incident.correctChat === false ? " (no era el grupo correcto)" : ""}</dd>
                            <dt>Origen</dt><dd>{SOURCE[incident.source]}</dd>
                            {incident.position && <><dt>Puesto</dt><dd>{incident.position}</dd></>}
                            {incident.person && <><dt>Persona</dt><dd>{incident.person}</dd></>}
                            {incident.notes && <><dt>Notas</dt><dd className="pre">{incident.notes}</dd></>}
                        </dl>
                    </section>

                    {incident.reports.length > 0 && (
                        <section className="panel pila">
                            <h2>Mensajes originales de WhatsApp</h2>
                            {incident.reports.map((report) => (
                                <div key={report.id} className="pila junta">
                                    <p className="chico suave">{report.senderName || "Sin nombre"} en {report.chatName}, {fmtWhen(report.firstAt).toLowerCase()}{report.status === "merged" ? " (reporte duplicado unido)" : ""}</p>
                                    <Thread messages={report.messages} />
                                </div>
                            ))}
                        </section>
                    )}
                </div>

                <div className="pila">
                    <section className="panel plano">
                        <div className="fila entre" style={{ padding: "1rem 1rem 0.5rem" }}>
                            <h2>Tareas</h2>
                            {canEdit && !cancelled && <button className="boton chico" type="button" onClick={() => setDialog("task")}><Icon name="mas" /> Asignar tarea</button>}
                        </div>
                        {incident.tasks.length === 0
                            ? <Empty title="Sin tareas asignadas">{canEdit && "Asigna una tarea para que alguien le dé seguimiento."}</Empty>
                            : <ul className="lista">{incident.tasks.map((task) => <TaskRow key={task.id} task={task} incidentId={incident.id} admin={admin} mine={task.assignee.id === user.id} canWrite={!isAll} />)}</ul>}
                    </section>

                    <section className="panel">
                        <h2>Historial</h2>
                        <ol className="historial">
                            {incident.events.map((event) => (
                                <li key={event.id}>{event.userName ? <strong>{event.userName}: </strong> : null}{event.detail}<div className="chico suave">{fmtDateTime(event.createdAt)}</div></li>
                            ))}
                        </ol>
                    </section>
                </div>
            </div>

            {dialog === "edit" && <EditModal incident={incident} onClose={() => setDialog(null)} />}
            {dialog === "task" && <TaskFormModal incidentId={incident.id} onClose={() => setDialog(null)} />}
            {dialog === "cancel" && (
                <Confirm title={`Cancelar incidencia ${incident.folioLabel}`} action="Sí, cancelar" back="Volver" danger busy={cancel.isPending} onClose={() => setDialog(null)} onConfirm={() => cancel.mutate(undefined)}>
                    <div className="pila">
                        <p>El folio se conserva, pero la incidencia sale de los indicadores y sus tareas dejan de aparecer en las bandejas. Se puede reactivar después.</p>
                        <Field label="Motivo" hint="Opcional."><input className="entrada" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Ej. Se aprobó por error" /></Field>
                    </div>
                </Confirm>
            )}
        </>
    );
}
