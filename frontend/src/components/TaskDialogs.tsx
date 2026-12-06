import { useState } from "react";
import { api } from "../api.ts";
import { fmtDay, localDate } from "../format.ts";
import { useAction, useCatalogs, useSettings, useUser } from "../hooks.ts";
import { submitOp, type SubmitResult } from "../offline/sync.ts";
import type { Task, TaskField, User } from "../types.ts";
import { TaskDraftFields, newTaskDraft, readTaskDrafts, type TaskDraft } from "./IncidentForm.tsx";
import { SubjectPicker } from "./SubjectPicker.tsx";
import { Field, Icon, Modal, dismiss, toast } from "./ui.tsx";

const REFRESH = [["tasks"], ["incidents"], ["requests"]];

const QUEUED = "Guardado en el teléfono. Se enviará solo cuando haya conexión.";

/**
 * Lo que captura el supervisor pasa por la cola del teléfono (funciona sin red);
 * lo del admin va directo al servidor, como siempre.
 */
function send(user: User, task: Task, kind: "complete" | "appeal" | "correct", payload: object, direct: () => Promise<unknown>): Promise<SubmitResult> {
    if (user.role !== "supervisor") return direct().then(() => "sent" as const);
    return submitOp({ userId: user.id, areaId: task.area.id, kind, taskId: task.id, incidentId: task.incidentId, label: task.folioLabel, payload });
}

/** Lo único que captura la supervisora: a quién atendió y cuándo. */
export function CompleteTaskModal({ task, onClose }: { task: Task; onClose: () => void }) {
    const [subjects, setSubjects] = useState<string[]>(task.subjectNames);
    const [doneDate, setDoneDate] = useState(task.doneDate ?? localDate());
    const [notes, setNotes] = useState(task.notes);
    const user = useUser();
    const complete = useAction(
        () => {
            const payload = { subjectNames: subjects, doneDate, notes };
            return send(user, task, "complete", payload, () => api.post(`/tasks/${task.id}/complete`, payload));
        },
        [...REFRESH, ["catalogs", "subjects"]],
        (result) => {
            toast(result === "queued" ? QUEUED : "Seguimiento registrado");
            dismiss(onClose);
        },
    );

    return (
        <Modal
            title="Registrar seguimiento"
            onClose={onClose}
            footer={
                <>
                    <button className="boton principal" form="seguimiento" disabled={complete.isPending}>Registrar seguimiento</button>
                </>
            }
        >
            <form
                id="seguimiento"
                className="pila"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (subjects.length === 0) return toast("Escribe a quién capacitaste, retroalimentaste o diste seguimiento", true);
                    complete.mutate(undefined);
                }}
            >
                <div className="aviso">
                    <strong>{task.actionType.name}</strong>
                    <div className="pre">{task.topic}</div>
                </div>
                <SubjectPicker
                    label="¿A quién capacitaste, retroalimentaste o diste seguimiento?"
                    hint="Un nombre por persona; presiona Enter o coma para agregar otra. Si fue a todo un equipo, escribe el equipo."
                    value={subjects}
                    onChange={setSubjects}
                />
                <Field label="Fecha en que se realizó">
                    <input className="entrada" type="date" value={doneDate} max={localDate()} onChange={(event) => setDoneDate(event.target.value)} required />
                </Field>
                <Field label="Notas" hint="Opcional. Qué se le dijo o qué se acordó.">
                    <textarea className="entrada" rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} />
                </Field>
            </form>
        </Modal>
    );
}

/** Alta o edición de una tarea (sólo admin). */
export function TaskFormModal({ incidentId, task, onClose }: { incidentId: number; task?: Task; onClose: () => void }) {
    const { data: catalogs } = useCatalogs();
    const { data: settings } = useSettings();
    const [draft, setDraft] = useState<TaskDraft | null>(
        task ? { key: 0, actionTypeId: task.actionType.id, topic: task.topic, assigneeId: task.assignee.id, dueDate: task.dueDate ?? "" } : null,
    );
    const current = draft ?? (settings ? newTaskDraft(settings.taskDueDays) : null);

    const save = useAction(
        (input: unknown) => (task ? api.patch(`/tasks/${task.id}`, input) : api.post(`/incidents/${incidentId}/tasks`, input)),
        REFRESH,
        () => { toast(task ? "Tarea guardada" : "Tarea asignada"); dismiss(onClose); },
    );

    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        if (!current) return;
        const tasks = readTaskDrafts([current]);
        if (typeof tasks === "string") return toast(tasks, true);
        save.mutate(tasks[0]);
    };

    return (
        <Modal
            title={task ? "Editar tarea" : "Asignar tarea"}
            onClose={onClose}
            wide
            footer={
                <>
                    <button className="boton principal" form="tarea" disabled={save.isPending || !current}>{task ? "Guardar tarea" : "Asignar tarea"}</button>
                </>
            }
        >
            <form id="tarea" onSubmit={submit}>
                {catalogs && current && <TaskDraftFields draft={current} catalogs={catalogs} keepActionTypeId={task?.actionType.id} onChange={(patch) => setDraft({ ...current, ...patch })} />}
            </form>
        </Modal>
    );
}


/** Apelar: "esta tarea no es de mi supervisión". El admin decide si reasigna o rechaza. */
export function AppealModal({ task, onClose }: { task: Task; onClose: () => void }) {
    const [reason, setReason] = useState("");
    const user = useUser();
    const appeal = useAction(() => send(user, task, "appeal", { reason }, () => api.post(`/tasks/${task.id}/appeal`, { reason })), REFRESH, (result) => {
        toast(result === "queued" ? QUEUED : "Apelación enviada al administrador");
        dismiss(onClose);
    });
    return (
        <Modal
            title="Apelar tarea"
            onClose={onClose}
            footer={<button className="boton principal" form="apelar" disabled={appeal.isPending || reason.trim().length < 3}>Enviar apelación</button>}
        >
            <form id="apelar" className="pila" onSubmit={(event) => { event.preventDefault(); appeal.mutate(undefined); }}>
                <div className="aviso">
                    <strong>{task.actionType.name}</strong>
                    <div className="pre">{task.topic}</div>
                </div>
                <p className="chico suave">Indica que esta tarea no es de tu supervisión. El plazo se pausa hasta que el administrador la reasigne o rechace la apelación. Sólo se puede apelar una vez.</p>
                <Field label="¿Por qué no es de tu supervisión?">
                    <textarea className="entrada" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Ej. Esto ocurrió en el turno nocturno" required autoFocus />
                </Field>
            </form>
        </Modal>
    );
}

const FIELDS: { value: TaskField; label: string; current: (task: Task) => string }[] = [
    { value: "action_type", label: "Acción a realizar", current: (task) => task.actionType.name },
    { value: "topic", label: "Qué debe hacer", current: (task) => task.topic },
    { value: "assignee", label: "Responsable", current: (task) => task.assignee.name },
    { value: "due_date", label: "Fecha límite", current: (task) => (task.dueDate ? fmtDay(task.dueDate) : "Sin fecha") },
];

/** Corregir: eliges qué campo de la tarea está mal y explicas por qué. */
export function CorrectModal({ task, onClose }: { task: Task; onClose: () => void }) {
    const [field, setField] = useState<TaskField | null>(null);
    const [reason, setReason] = useState("");
    const user = useUser();
    const correct = useAction(() => send(user, task, "correct", { field, reason }, () => api.post(`/tasks/${task.id}/correct`, { field, reason })), REFRESH, (result) => {
        toast(result === "queued" ? QUEUED : "Corrección enviada al administrador");
        dismiss(onClose);
    });
    return (
        <Modal
            title="Corregir tarea"
            onClose={onClose}
            footer={<button className="boton principal" form="corregir" disabled={correct.isPending || !field || reason.trim().length < 3}>Enviar corrección</button>}
        >
            <form id="corregir" className="pila" onSubmit={(event) => { event.preventDefault(); correct.mutate(undefined); }}>
                <div className="campo">
                    <span>¿Qué campo está mal?</span>
                    <div className="opciones-campo" role="radiogroup" aria-label="Campo a corregir">
                        {FIELDS.map((option) => {
                            const blocked = task.rejectedFields.includes(option.value);
                            return (
                                <button key={option.value} type="button" role="radio" aria-checked={field === option.value} disabled={blocked} onClick={() => setField(option.value)}>
                                    <span className="crece">
                                        <strong>{option.label}</strong>
                                        <span className="chico suave corta">{blocked ? "El administrador ya rechazó esta corrección" : option.current(task)}</span>
                                    </span>
                                    {field === option.value && <Icon name="listo" />}
                                </button>
                            );
                        })}
                    </div>
                </div>
                {field && (
                    <Field label="¿Por qué está mal?">
                        <textarea className="entrada" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Ej. Dice planchado, pero a quien hay que supervisar es al personal de empaque" required autoFocus />
                    </Field>
                )}
            </form>
        </Modal>
    );
}
