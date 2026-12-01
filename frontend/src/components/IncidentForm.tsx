import { addDays, fromLocalInput, localDate, toLocalInput } from "../format.ts";
import type { Catalogs, DraftTask, IncidentInput, TaskInput } from "../types.ts";
import { Field, Icon, MultiSelect, Segmented } from "./ui.tsx";

export interface TaskDraft { key: number; actionTypeId: number | ""; topic: string; assigneeId: number | ""; dueDate: string; rationale?: string }

let nextKey = 1;
export const newTaskDraft = (dueDays: number): TaskDraft => ({ key: nextKey++, actionTypeId: "", topic: "", assigneeId: "", dueDate: addDays(localDate(), dueDays) });

/** Una tarea recomendada por la IA, lista para editar. */
export const taskDraftFrom = (task: DraftTask): TaskDraft => ({
    key: nextKey++,
    actionTypeId: task.actionTypeId ?? "",
    topic: task.topic,
    assigneeId: task.assigneeId ?? "",
    dueDate: task.dueDate,
    rationale: task.rationale,
});

/** Convierte los borradores en tareas, o explica qué falta. */
export function readTaskDrafts(drafts: TaskDraft[]): TaskInput[] | string {
    const tasks: TaskInput[] = [];
    for (const [index, draft] of drafts.entries()) {
        const label = drafts.length > 1 ? `Tarea ${index + 1}: ` : "";
        if (draft.actionTypeId === "") return `${label}elige la acción a realizar.`;
        if (draft.assigneeId === "") return `${label}elige a la persona responsable.`;
        if (!draft.topic.trim()) return `${label}describe qué debe hacer.`;
        tasks.push({ actionTypeId: draft.actionTypeId, topic: draft.topic.trim(), assigneeId: draft.assigneeId, dueDate: draft.dueDate || null });
    }
    return tasks;
}

export type IncidentFormValue = IncidentInput & { reportedAtLocal: string };

export const emptyIncident = (): IncidentFormValue => ({
    description: "", reportedAt: "", reportedAtLocal: toLocalInput(new Date().toISOString()), correctChat: true, reporter: "",
    categoryId: null, priority: "media", clientIds: [], departmentIds: [], chatIds: [], notes: "",
});

/** Valida lo mínimo y deja la fecha en el formato de la API, o explica qué falta. */
export function readIncident(value: IncidentFormValue): IncidentInput | string {
    if (!value.description.trim()) return "Escribe la descripción de la incidencia.";
    if (!value.reportedAtLocal) return "Indica la fecha y hora del reporte.";
    const { reportedAtLocal, ...rest } = value;
    return { ...rest, description: value.description.trim(), reporter: value.reporter.trim() || "N/A", reportedAt: fromLocalInput(reportedAtLocal) };
}

const active = <T extends { id: number; active: boolean }>(items: T[], keep: number[] = []) => items.filter((item) => item.active || keep.includes(item.id));

/** Datos de la incidencia: las mismas columnas de la hoja "Incidencias", más categoría y prioridad. */
export function IncidentFields({ value, onChange, catalogs, withChats, withNotes }: {
    value: IncidentFormValue;
    onChange: (patch: Partial<IncidentFormValue>) => void;
    catalogs: Catalogs;
    withChats?: boolean;
    withNotes?: boolean;
}) {
    return (
        <div className="pila">
            <Field label="Incidencia">
                <textarea className="entrada" rows={4} value={value.description} onChange={(event) => onChange({ description: event.target.value })} required />
            </Field>
            <div className="rejilla dos">
                <Field label="Fecha y hora del reporte">
                    <input className="entrada" type="datetime-local" value={value.reportedAtLocal} max={`${localDate()}T23:59`} onChange={(event) => onChange({ reportedAtLocal: event.target.value })} required />
                </Field>
                <Field label="Reportó" hint="Escribe N/A si no se identifica.">
                    <input className="entrada" value={value.reporter} onChange={(event) => onChange({ reporter: event.target.value })} maxLength={120} />
                </Field>
            </div>
            <div className="rejilla dos">
                <MultiSelect label="Cliente" options={active(catalogs.clients, value.clientIds)} value={value.clientIds} onChange={(clientIds) => onChange({ clientIds })} placeholder="Sin cliente (interno)" />
                <MultiSelect label="Departamento" options={active(catalogs.departments, value.departmentIds)} value={value.departmentIds} onChange={(departmentIds) => onChange({ departmentIds })} placeholder="Sin departamento" />
            </div>
            {withChats && <MultiSelect label="Grupo donde se reportó" options={catalogs.chats} value={value.chatIds} onChange={(chatIds) => onChange({ chatIds })} placeholder="No llegó por WhatsApp" />}
            <div className="rejilla dos">
                <Field label="Categoría">
                    <select className="entrada" value={value.categoryId ?? ""} onChange={(event) => onChange({ categoryId: event.target.value ? Number(event.target.value) : null })}>
                        <option value="">Sin categoría</option>
                        {active(catalogs.categories, value.categoryId ? [value.categoryId] : []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                    </select>
                </Field>
                <Field label="¿Se reportó en el grupo correcto?">
                    <select className="entrada" value={value.correctChat === null ? "" : value.correctChat ? "si" : "no"} onChange={(event) => onChange({ correctChat: event.target.value === "" ? null : event.target.value === "si" })}>
                        <option value="si">Sí</option>
                        <option value="no">No</option>
                        <option value="">No aplica</option>
                    </select>
                </Field>
            </div>
            <div className="campo">
                <span id="prioridad">Prioridad</span>
                <Segmented label="Prioridad" value={value.priority} onChange={(priority) => onChange({ priority })} options={[{ value: "alta", label: "Alta" }, { value: "media", label: "Media" }, { value: "baja", label: "Baja" }]} />
            </div>
            {withNotes && (
                <Field label="Notas">
                    <textarea className="entrada" rows={2} value={value.notes} onChange={(event) => onChange({ notes: event.target.value })} />
                </Field>
            )}
        </div>
    );
}

export function TaskDraftFields({ draft, onChange, catalogs, keepActionTypeId }: { draft: TaskDraft; onChange: (patch: Partial<TaskDraft>) => void; catalogs: Catalogs; keepActionTypeId?: number }) {
    return (
        <div className="pila junta">
            <div className="rejilla tres">
                <Field label="Acción a realizar">
                    <select className="entrada" value={draft.actionTypeId} onChange={(event) => onChange({ actionTypeId: event.target.value ? Number(event.target.value) : "" })}>
                        <option value="">Elige…</option>
                        {active(catalogs.actionTypes, keepActionTypeId ? [keepActionTypeId] : []).map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                    </select>
                </Field>
                <Field label="Responsable">
                    <select className="entrada" value={draft.assigneeId} onChange={(event) => onChange({ assigneeId: event.target.value ? Number(event.target.value) : "" })}>
                        <option value="">Elige…</option>
                        {catalogs.assignees.map((person) => <option key={person.id} value={person.id}>{person.name}{person.title ? ` (${person.title})` : ""}</option>)}
                    </select>
                </Field>
                <Field label="Fecha límite">
                    <input className="entrada" type="date" value={draft.dueDate} onChange={(event) => onChange({ dueDate: event.target.value })} />
                </Field>
            </div>
            <Field label="Qué debe hacer">
                <textarea className="entrada" rows={2} value={draft.topic} onChange={(event) => onChange({ topic: event.target.value })} placeholder="Ej. Retroalimentar al equipo de empaque sobre el amarre de los bultos" />
            </Field>
        </div>
    );
}

/** Lista de tareas que se crean junto con la incidencia. */
export function TaskDrafts({ drafts, onChange, catalogs, dueDays }: { drafts: TaskDraft[]; onChange: (drafts: TaskDraft[]) => void; catalogs: Catalogs; dueDays: number }) {
    return (
        <div className="pila">
            {drafts.length === 0 && <p className="suave">Sin tareas. La incidencia quedará registrada y podrás asignarlas después.</p>}
            {drafts.map((draft, index) => (
                <fieldset key={draft.key} className="panel" style={{ margin: 0 }}>
                    <legend className="fila" style={{ padding: "0 0.375rem" }}>
                        <strong>Tarea {index + 1}</strong>
                        <button className="boton texto chico peligro" type="button" onClick={() => onChange(drafts.filter((item) => item !== draft))}>Quitar</button>
                    </legend>
                    <TaskDraftFields draft={draft} catalogs={catalogs} onChange={(patch) => onChange(drafts.map((item) => (item === draft ? { ...item, ...patch } : item)))} />
                    {draft.rationale && <p className="por-que"><Icon name="chispa" />{draft.rationale}</p>}
                </fieldset>
            ))}
            <div>
                <button className="boton" type="button" onClick={() => onChange([...drafts, newTaskDraft(dueDays)])}><Icon name="mas" /> Agregar tarea</button>
            </div>
        </div>
    );
}
