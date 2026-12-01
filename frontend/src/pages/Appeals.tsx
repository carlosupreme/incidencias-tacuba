import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../api.ts";
import { ChooseArea } from "../components/AreaGate.tsx";
import { Empty, Field, Folio, Loading, Modal, Segmented, dismiss, toast } from "../components/ui.tsx";
import { addDays, fmtDay, fmtWhen, localDate, plural } from "../format.ts";
import { useAction, useArea, useCatalogs } from "../hooks.ts";
import type { Catalogs, TaskRequest } from "../types.ts";
import { InboxTabs } from "./Inbox.tsx";

const REFRESH = [["requests"], ["tasks"], ["incidents"]];

/**
 * Fecha propuesta al resolver: la original recorrida por la pausa. Si la tarea
 * ya venía vencida no se puede dejar una fecha pasada, así que se propone mañana.
 */
function proposedDue(request: TaskRequest) {
    const today = localDate();
    const late = !request.suggestedDueDate || request.suggestedDueDate < today;
    return { date: late ? addDays(today, 1) : request.suggestedDueDate!, late };
}

const dueHint = (request: TaskRequest) => {
    if (proposedDue(request).late && request.suggestedDueDate) return "Ya venía vencida; elige hasta cuándo tiene para atenderla.";
    return request.pausedDays ? `Se recorrió ${plural(request.pausedDays, "día", "días")} por la pausa.` : undefined;
};

/** Aceptar: reasignar (apelación) o aplicar el valor correcto (corrección). */
function AcceptModal({ request, catalogs, onClose }: { request: TaskRequest; catalogs: Catalogs; onClose: () => void }) {
    const reassign = request.kind === "appeal" || request.field === "assignee";
    const [assigneeId, setAssigneeId] = useState("");
    const [actionTypeId, setActionTypeId] = useState(String(request.task.actionType.id));
    const [topic, setTopic] = useState(request.task.topic);
    const [dueDate, setDueDate] = useState(proposedDue(request).date);
    const [note, setNote] = useState("");
    const today = localDate();

    const accept = useAction(
        () => api.post(`/requests/${request.id}/resolve`, {
            decision: "accept",
            note: note || undefined,
            dueDate: dueDate || null,
            ...(reassign ? { assigneeId: Number(assigneeId) } : {}),
            ...(request.field === "action_type" ? { actionTypeId: Number(actionTypeId) } : {}),
            ...(request.field === "topic" ? { topic } : {}),
        }),
        REFRESH,
        () => { toast(reassign ? "Tarea reasignada" : "Corrección aplicada"); dismiss(onClose); },
    );

    const ready = (!reassign || assigneeId !== "") && (request.field !== "topic" || topic.trim() !== "") && (request.field !== "due_date" || dueDate !== "");
    const others = catalogs.assignees.filter((person) => person.id !== request.task.assignee.id);

    return (
        <Modal
            title={reassign ? "Reasignar tarea" : "Aplicar corrección"}
            onClose={onClose}
            footer={<button className="boton principal" form="aceptar" disabled={!ready || accept.isPending}>{reassign ? "Reasignar" : "Aplicar corrección"}</button>}
        >
            <form id="aceptar" className="pila" onSubmit={(event) => { event.preventDefault(); accept.mutate(undefined); }}>
                <div className="aviso"><strong>{request.requester.name}:</strong> <span className="pre">{request.reason}</span></div>
                {reassign && (
                    <Field label="Nuevo responsable">
                        <select className="entrada" value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)} required>
                            <option value="">Elige…</option>
                            {others.map((person) => <option key={person.id} value={person.id}>{person.name}{person.title ? ` (${person.title})` : ""}</option>)}
                        </select>
                    </Field>
                )}
                {request.field === "action_type" && (
                    <Field label="Acción correcta">
                        <select className="entrada" value={actionTypeId} onChange={(event) => setActionTypeId(event.target.value)}>
                            {catalogs.actionTypes.filter((type) => type.active || type.id === request.task.actionType.id).map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                        </select>
                    </Field>
                )}
                {request.field === "topic" && (
                    <Field label="Qué debe hacer">
                        <textarea className="entrada" rows={3} value={topic} onChange={(event) => setTopic(event.target.value)} required />
                    </Field>
                )}
                <Field label={request.field === "due_date" ? "Fecha correcta" : "Fecha límite"} hint={dueHint(request)}>
                    <input className="entrada" type="date" min={today} value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
                </Field>
                <Field label="Nota para el supervisor" hint="Opcional.">
                    <input className="entrada" value={note} onChange={(event) => setNote(event.target.value)} />
                </Field>
            </form>
        </Modal>
    );
}

function RejectModal({ request, onClose }: { request: TaskRequest; onClose: () => void }) {
    const [note, setNote] = useState("");
    const [dueDate, setDueDate] = useState(proposedDue(request).date);
    const reject = useAction(
        () => api.post(`/requests/${request.id}/resolve`, { decision: "reject", note, dueDate: dueDate || null }),
        REFRESH,
        () => { toast(request.kind === "appeal" ? "Apelación rechazada" : "Corrección rechazada"); dismiss(onClose); },
    );
    return (
        <Modal
            title={request.kind === "appeal" ? "Rechazar apelación" : "Rechazar corrección"}
            onClose={onClose}
            footer={<button className="boton principal" form="rechazar" disabled={!note.trim() || reject.isPending}>Rechazar</button>}
        >
            <form id="rechazar" className="pila" onSubmit={(event) => { event.preventDefault(); reject.mutate(undefined); }}>
                <p className="chico suave">La tarea sigue con {request.requester.name}. {request.kind === "appeal" ? "No podrá volver a apelarla." : "No podrá volver a pedir corregir este campo."}</p>
                <Field label="Motivo" hint="El supervisor lo va a ver.">
                    <textarea className="entrada" rows={3} value={note} onChange={(event) => setNote(event.target.value)} required autoFocus />
                </Field>
                <Field label="Fecha límite" hint={dueHint(request)}>
                    <input className="entrada" type="date" min={localDate()} value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
                </Field>
            </form>
        </Modal>
    );
}

function RequestCard({ request, catalogs }: { request: TaskRequest; catalogs: Catalogs }) {
    const [dialog, setDialog] = useState<"accept" | "reject" | null>(null);
    const appeal = request.kind === "appeal";
    const pending = request.status === "pending";
    const current = request.field === "action_type" ? request.task.actionType.name
        : request.field === "assignee" ? request.task.assignee.name
        : request.field === "due_date" ? (request.task.dueDate ? fmtDay(request.task.dueDate) : "Sin fecha")
        : null;
    return (
        <article className="tarea">
            <div className="fila">
                <Folio folio={request.task.folioLabel} to={`/incidencias/${request.task.incidentId}`} />
                <span className={`sello ${appeal ? "rojo" : "ambar"}`}>{appeal ? "Apelación" : `Corrección: ${request.fieldLabel}`}</span>
                <span className="crece" />
                {pending
                    ? <span className="chico suave">Plazo en pausa{request.pausedDays ? ` hace ${plural(request.pausedDays, "día", "días")}` : ""}</span>
                    : <span className={`sello ${request.status === "accepted" ? "verde" : "gris"}`}>{request.status === "accepted" ? "Aceptada" : "Rechazada"}</span>}
            </div>
            <div>
                <strong>{request.requester.name}</strong> <span className="chico suave">{fmtWhen(request.createdAt).toLowerCase()}</span>
                <p className="que pre">{request.reason}</p>
            </div>
            <div className="origen">
                <div className="chico suave">{request.task.actionType.name}, responsable: {request.task.assignee.name}</div>
                <div className="pre">{request.task.topic}</div>
                {current && <div className="chico" style={{ marginTop: "0.25rem" }}><strong>{request.fieldLabel} actual:</strong> {current}</div>}
            </div>
            {!pending && (
                <p className="chico suave">{request.resolverName ? `${request.resolverName}, ` : ""}{request.resolvedAt ? fmtWhen(request.resolvedAt).toLowerCase() : ""}{request.resolutionNote ? `: ${request.resolutionNote}` : ""}</p>
            )}
            {pending && (
                <div className="fila fin">
                    <Link className="boton chico" to={`/incidencias/${request.task.incidentId}`}>Ver incidencia</Link>
                    <button className="boton chico peligro" type="button" onClick={() => setDialog("reject")}>Rechazar</button>
                    <button className="boton chico principal" type="button" onClick={() => setDialog("accept")}>{appeal || request.field === "assignee" ? "Reasignar" : "Aplicar corrección"}</button>
                </div>
            )}
            {dialog === "accept" && <AcceptModal request={request} catalogs={catalogs} onClose={() => setDialog(null)} />}
            {dialog === "reject" && <RejectModal request={request} onClose={() => setDialog(null)} />}
        </article>
    );
}

function AppealsBody() {
    const [status, setStatus] = useState<"pending" | "resolved">("pending");
    const { data: catalogs } = useCatalogs();
    const { data: requests } = useQuery({ queryKey: ["requests", "list", status], queryFn: () => api.get<TaskRequest[]>(`/requests?status=${status}`) });
    const { data: count } = useQuery({ queryKey: ["requests", "count"], queryFn: () => api.get<{ pending: number }>("/requests/count") });
    return (
        <>
            <div className="titulo">
                <div>
                    <h1>Apelaciones</h1>
                    <p className="suave">Tareas que un supervisor apeló o pidió corregir.</p>
                </div>
                <Segmented label="Estado" value={status} onChange={setStatus} options={[{ value: "pending", label: count?.pending ? `Por resolver (${count.pending})` : "Por resolver" }, { value: "resolved", label: "Resueltas" }]} />
            </div>
            <InboxTabs requests={count?.pending} />
            {!requests || !catalogs ? <Loading /> : requests.length === 0 ? (
                <div className="panel"><Empty title={status === "pending" ? "Nada por resolver" : "Aún no hay resueltas"}>{status === "pending" && "Cuando un supervisor apele o pida corregir una tarea, aparecerá aquí."}</Empty></div>
            ) : (
                <div className="pila">{requests.map((request) => <RequestCard key={request.id} request={request} catalogs={catalogs} />)}</div>
            )}
        </>
    );
}

export function Appeals() {
    const { isAll } = useArea();
    if (isAll) return <><div className="titulo"><h1>Apelaciones</h1></div><ChooseArea what="sus apelaciones" /></>;
    return <AppealsBody />;
}
