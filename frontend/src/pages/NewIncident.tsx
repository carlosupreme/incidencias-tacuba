import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../api.ts";
import { IncidentFields, TaskDrafts, emptyIncident, readIncident, readTaskDrafts, type TaskDraft } from "../components/IncidentForm.tsx";
import { Icon, Loading, toast } from "../components/ui.tsx";
import { ChooseArea } from "../components/AreaGate.tsx";
import { useAction, useArea, useCatalogs, useSettings } from "../hooks.ts";

/** Incidencias que no llegaron por WhatsApp (una llamada, algo visto en planta). */
export function NewIncident() {
    const { isAll } = useArea();
    if (isAll) return <><div className="titulo"><h1>Nueva incidencia</h1></div><ChooseArea what="dónde registrarla" /></>;
    return <NewIncidentForm />;
}

function NewIncidentForm() {
    const navigate = useNavigate();
    const { data: catalogs } = useCatalogs();
    const { data: settings } = useSettings();
    const [form, setForm] = useState(emptyIncident);
    const [drafts, setDrafts] = useState<TaskDraft[]>([]);

    const create = useAction(
        (body: unknown) => api.post<{ id: number; folioLabel: string }>("/incidents", body),
        [["incidents"], ["tasks"]],
        ({ id, folioLabel }) => { toast(`Incidencia ${folioLabel} creada`); navigate(`/incidencias/${id}`, { replace: true }); },
    );

    if (!catalogs || !settings) return <Loading />;

    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        const incident = readIncident(form);
        if (typeof incident === "string") return toast(incident, true);
        const tasks = readTaskDrafts(drafts);
        if (typeof tasks === "string") return toast(tasks, true);
        create.mutate({ ...incident, tasks });
    };

    return (
        <>
            <Link className="boton texto" to="/incidencias"><Icon name="atras" /> Incidencias</Link>
            <div className="titulo"><h1>Nueva incidencia</h1></div>
            <form className="panel pila" onSubmit={submit} style={{ maxWidth: "52rem" }}>
                <IncidentFields value={form} catalogs={catalogs} withChats withNotes onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} />
                <h2>Tareas para supervisión</h2>
                <TaskDrafts drafts={drafts} onChange={setDrafts} catalogs={catalogs} dueDays={settings.taskDueDays} />
                <div className="fila fin">
                    <Link className="boton" to="/incidencias">Cancelar</Link>
                    <button className="boton principal" disabled={create.isPending}>Crear incidencia</button>
                </div>
            </form>
        </>
    );
}
