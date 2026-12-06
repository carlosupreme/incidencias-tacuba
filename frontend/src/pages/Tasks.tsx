import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, query } from "../api.ts";
import { PendingBadge, PendingNote, usePendingOp } from "../components/Offline.tsx";
import { AppealModal, CompleteTaskModal, CorrectModal } from "../components/TaskDialogs.tsx";
import { Empty, Folio, Icon, Loading, PriorityBadge, names } from "../components/ui.tsx";
import { fmtDay, fmtDue, fmtWhen } from "../format.ts";
import { useArea, useCatalogs, useUser } from "../hooks.ts";
import type { Task } from "../types.ts";

const REVIEW_LABEL = { appeal: "En apelación", correction: "En corrección" } as const;

/** Por qué la tarea está en pausa, o cómo terminó su última apelación. */
export function RequestNote({ task }: { task: Task }) {
    if (task.openRequest) {
        return (
            <div className="aviso ambar chico">
                <strong>{REVIEW_LABEL[task.openRequest.kind]}, plazo en pausa.</strong> {task.openRequest.reason}
            </div>
        );
    }
    if (task.lastRequest?.status === "rejected" && task.status === "pendiente") {
        return (
            <div className="aviso chico">
                <strong>{task.lastRequest.kind === "appeal" ? "Apelación rechazada." : "Corrección rechazada."}</strong> {task.lastRequest.note}
            </div>
        );
    }
    return null;
}

export function TaskCard({ task, showAssignee, highlight, onComplete }: { task: Task; showAssignee: boolean; highlight?: boolean; onComplete?: () => void }) {
    const user = useUser();
    const { isAll } = useArea();
    const due = fmtDue(task.dueDate);
    const ref = useRef<HTMLElement>(null);
    const [dialog, setDialog] = useState<"appeal" | "correct" | null>(null);
    useEffect(() => { if (highlight) ref.current?.scrollIntoView({ block: "center" }); }, [highlight]);

    const mine = user.role === "supervisor" && task.assignee.id === user.id;
    // Lo capturado sin red ya cuenta para la persona: no se vuelve a ofrecer.
    const pending = usePendingOp(task);
    const open = task.status === "pendiente" && !isAll && !pending;

    return (
        <article ref={ref} className={`tarea${task.status === "realizada" ? " realizada" : task.overdue ? " atrasada" : ""}`} style={highlight ? { outline: "3px solid var(--tint)" } : undefined}>
            <div className="fila">
                <Folio folio={task.folioLabel} to={`/incidencias/${task.incidentId}`} />
                <strong>{task.actionType.name}</strong>
                <span className="crece" />
                {pending
                    ? <PendingBadge op={pending} />
                    : task.status === "realizada"
                    ? <span className="sello verde">Realizada{task.doneDate ? ` el ${fmtDay(task.doneDate)}` : ""}</span>
                    : task.openRequest
                        ? <span className="sello ambar">{REVIEW_LABEL[task.openRequest.kind]}</span>
                        : <span className={`sello ${due.late ? "rojo" : "gris"}`}>{due.text}</span>}
            </div>
            <p className="que pre">{task.topic}</p>
            <div className="origen">
                <div className="corta">{task.incidentDescription}</div>
                <div className="chico suave fila" style={{ marginTop: "0.25rem" }}>
                    <span>{names(task.clients, "Sin cliente")}</span>
                    <span>Reportada {fmtWhen(task.reportedAt).toLowerCase()}</span>
                    {task.incidentPriority === "alta" && <PriorityBadge priority="alta" />}
                </div>
            </div>
            <RequestNote task={task} />
            {pending && <PendingNote op={pending} />}
            {task.status === "realizada" && (
                <p className="chico"><strong>Se atendió a:</strong> {task.subjectNames.join(", ") || task.subjects || "sin registrar"}{task.notes ? `. ${task.notes}` : ""}</p>
            )}
            <div className="fila entre">
                <span className="chico suave">{showAssignee ? `Responsable: ${task.assignee.name}` : ""}</span>
                <span className="fila">
                    <Link className="boton chico" to={`/incidencias/${task.incidentId}`}>Ver incidencia y fotos</Link>
                    {open && mine && <button className="boton chico" type="button" onClick={() => setDialog("correct")}><Icon name="corregir" /> Corregir</button>}
                    {open && mine && task.canAppeal && <button className="boton chico peligro" type="button" onClick={() => setDialog("appeal")}><Icon name="apelar" /> Apelar</button>}
                    {open && onComplete && <button className="boton chico principal" type="button" onClick={onComplete}>Registrar seguimiento</button>}
                </span>
            </div>
            {dialog === "appeal" && <AppealModal task={task} onClose={() => setDialog(null)} />}
            {dialog === "correct" && <CorrectModal task={task} onClose={() => setDialog(null)} />}
        </article>
    );
}

const TABS = [
    { value: "pendiente", label: "Pendientes" },
    { value: "atrasada", label: "Atrasadas" },
    { value: "en_revision", label: "En apelación" },
    { value: "realizada", label: "Realizadas" },
];

export function Tasks() {
    const user = useUser();
    const admin = user.role === "admin";
    const [params, setParams] = useSearchParams();
    const status = TABS.some((tab) => tab.value === params.get("estado")) ? params.get("estado")! : "pendiente";
    const assigneeId = admin ? params.get("responsable") ?? "" : "";
    const highlighted = Number(params.get("tarea")) || null;
    const [completing, setCompleting] = useState<Task | null>(null);

    const { data: catalogs } = useCatalogs();
    const { data: tasks } = useQuery({
        queryKey: ["tasks", "list", status, assigneeId],
        queryFn: () => api.get<Task[]>(`/tasks${query({ status, assigneeId })}`),
    });
    const { data: summary } = useQuery({ queryKey: ["tasks", "summary"], queryFn: () => api.get<{ pending: number; inReview: number; overdue: number }>("/tasks/summary") });

    const set = (key: string, value: string) => {
        const next = new URLSearchParams(params);
        if (value) next.set(key, value); else next.delete(key);
        next.delete("tarea");
        setParams(next, { replace: true });
    };

    const counts: Record<string, number | undefined> = { pendiente: summary?.pending, atrasada: summary?.overdue, en_revision: summary?.inReview };

    return (
        <>
            <div className="titulo">
                <div>
                    <h1>{admin ? "Tareas" : "Mis tareas"}</h1>
                    {!admin && <p className="suave">Lo que te toca atender de las incidencias reportadas.</p>}
                </div>
                {admin && catalogs && (
                    <select className="entrada" style={{ width: "auto" }} aria-label="Responsable" value={assigneeId} onChange={(event) => set("responsable", event.target.value)}>
                        <option value="">Todas las personas</option>
                        {catalogs.assignees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                    </select>
                )}
            </div>

            <div className="pestanas" role="tablist">
                {TABS.map((tab) => (
                    <button key={tab.value} type="button" role="tab" aria-selected={status === tab.value} onClick={() => set("estado", tab.value === "pendiente" ? "" : tab.value)}>
                        {tab.label}
                        {counts[tab.value] ? <span className={`sello ${tab.value === "atrasada" ? "rojo" : ""}`}>{counts[tab.value]}</span> : null}
                    </button>
                ))}
            </div>

            {!tasks ? <Loading /> : tasks.length === 0 ? (
                <div className="panel">
                    <Empty title={status === "realizada" ? "Aún no hay tareas realizadas" : status === "atrasada" ? "Nada atrasado" : status === "en_revision" ? "Ninguna en apelación" : "Sin tareas pendientes"}>
                        {status === "pendiente" && "Cuando se te asigne una tarea aparecerá aquí."}
                    </Empty>
                </div>
            ) : (
                <div className="pila">
                    {tasks.map((task) => (
                        <TaskCard key={task.id} task={task} showAssignee={admin} highlight={task.id === highlighted} onComplete={() => setCompleting(task)} />
                    ))}
                    {tasks.length === 500 && <p className="suave chico">Se muestran las primeras 500.</p>}
                </div>
            )}

            {completing && <CompleteTaskModal task={completing} onClose={() => setCompleting(null)} />}
        </>
    );
}
