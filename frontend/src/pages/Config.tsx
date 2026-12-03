import { useQuery } from "@tanstack/react-query";
import { useSubjects } from "../components/SubjectPicker.tsx";
import { useEffect, useState } from "react";
import { NavLink, useNavigate, useParams } from "react-router";
import { api } from "../api.ts";
import { ChooseArea } from "../components/AreaGate.tsx";
import { SystemPanel } from "../components/SystemPanel.tsx";
import { Confirm, Empty, Field, Icon, Loading, Modal, dismiss, toast } from "../components/ui.tsx";
import { fmtWhen, plural } from "../format.ts";
import { useAction, useArea, useCatalogs, useSettings, useUser } from "../hooks.ts";
import type { AppSettings, Catalogs, ManagedArea, ManagedGroup, ManagedUser, Named, Role, WhatsAppStatus, Subject } from "../types.ts";

// ---------- Personas ----------

function UserModal({ user, areas, onClose }: { user?: ManagedUser; areas: ManagedArea[]; onClose: () => void }) {
    const [form, setForm] = useState({
        name: user?.name ?? "",
        username: user?.username ?? "",
        title: user?.title ?? "",
        role: (user?.role ?? "supervisor") as Role,
        isSuperAdmin: user?.isSuperAdmin ?? false,
        areaIds: user?.areas.map((area) => area.id) ?? [],
        password: "",
    });
    const save = useAction(
        () => {
            const body = { ...form, isSuperAdmin: form.role === "admin" && form.isSuperAdmin, password: form.password || undefined };
            return user ? api.patch(`/users/${user.id}`, body) : api.post("/users", body);
        },
        [["users"], ["catalogs"], ["areas"], ["me"]],
        () => { toast(user ? "Persona guardada" : "Persona agregada"); dismiss(onClose); },
    );
    const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
    const options = areas.filter((area) => area.active || form.areaIds.includes(area.id));
    const toggleArea = (id: number) => set({ areaIds: form.areaIds.includes(id) ? form.areaIds.filter((item) => item !== id) : [...form.areaIds, id] });
    const allAreas = options.length > 1 && options.every((area) => form.areaIds.includes(area.id));

    return (
        <Modal title={user ? `Editar a ${user.name}` : "Agregar persona"} onClose={onClose} footer={<button className="boton principal" form="persona" disabled={save.isPending || form.areaIds.length === 0}>{user ? "Guardar persona" : "Agregar persona"}</button>}>
            <form id="persona" className="pila" onSubmit={(event) => { event.preventDefault(); save.mutate(undefined); }}>
                <Field label="Nombre"><input className="entrada" value={form.name} onChange={(event) => set({ name: event.target.value })} required autoFocus /></Field>
                <Field label="Puesto" hint="Ej. Supervisora de lavandería, turno diurno."><input className="entrada" value={form.title} onChange={(event) => set({ title: event.target.value })} /></Field>
                <Field label="Tipo de acceso">
                    <select className="entrada" value={form.role} onChange={(event) => set({ role: event.target.value as Role })}>
                        <option value="supervisor">Supervisión: ve y atiende sus tareas</option>
                        <option value="admin">Administración: aprueba y administra sus áreas</option>
                    </select>
                </Field>
                <div className="campo">
                    <span>Áreas</span>
                    <div className="chips">
                        {options.map((area) => (
                            <button key={area.id} type="button" aria-pressed={form.areaIds.includes(area.id)} onClick={() => toggleArea(area.id)}>
                                {form.areaIds.includes(area.id) && <Icon name="listo" />}{area.name}
                            </button>
                        ))}
                    </div>
                    <small>{form.areaIds.length === 0 ? "Asigna al menos un área." : form.role === "admin" && allAreas ? "Con todas las áreas también podrá ver \"Todas las áreas\"." : "Sólo verá lo de estas áreas."}</small>
                </div>
                {form.role === "admin" && (
                    <label className="interruptor">
                        <span className="crece"><strong>Súper administrador</strong><small>Administra personas, áreas, WhatsApp y clientes.</small></span>
                        <input type="checkbox" role="switch" checked={form.isSuperAdmin} onChange={(event) => set({ isSuperAdmin: event.target.checked })} />
                    </label>
                )}
                <Field label="Usuario para entrar"><input className="entrada" value={form.username} onChange={(event) => set({ username: event.target.value })} autoCapitalize="none" autoComplete="off" required /></Field>
                <Field label={user ? "Contraseña nueva" : "Contraseña"} hint={user ? "Déjala vacía para no cambiarla. Si la cambias, se cierra su sesión." : "Al menos 6 caracteres. Podrá cambiarla al entrar."}>
                    <input className="entrada" type="text" autoComplete="off" value={form.password} onChange={(event) => set({ password: event.target.value })} minLength={6} required={!user} />
                </Field>
            </form>
        </Modal>
    );
}

function People() {
    const me = useUser();
    const { data: users } = useQuery({ queryKey: ["users"], queryFn: () => api.get<ManagedUser[]>("/users") });
    const { data: areas } = useQuery({ queryKey: ["areas", "list"], queryFn: () => api.get<ManagedArea[]>("/areas") });
    const [editing, setEditing] = useState<ManagedUser | "new" | null>(null);
    const [removing, setRemoving] = useState<ManagedUser | null>(null);
    const toggle = useAction((user: ManagedUser) => api.patch(`/users/${user.id}`, { active: !user.active }), [["users"], ["catalogs"]]);
    const remove = useAction((user: ManagedUser) => api.delete(`/users/${user.id}`), [["users"], ["catalogs"]], () => { toast("Persona eliminada"); setRemoving(null); });

    if (!users || !areas) return <Loading />;
    return (
        <>
            <div className="fila entre" style={{ marginBottom: "0.75rem" }}>
                <p className="suave">Quién puede entrar y a qué áreas.</p>
                <button className="boton principal" type="button" onClick={() => setEditing("new")}>Agregar persona</button>
            </div>
            <ul className="lista panel plano">
                {users.map((user) => (
                    <li key={user.id} className="fila entre">
                        <div className="crece">
                            <strong>{user.name}</strong> {!user.active && <span className="sello gris">Sin acceso</span>} {user.isSuperAdmin ? <span className="sello">Súper admin</span> : user.role === "admin" && <span className="sello">Administración</span>}
                            <div className="chico suave">{user.title ? `${user.title}, ` : ""}usuario {user.username}{user.pendingTasks ? `, ${plural(user.pendingTasks, "tarea pendiente", "tareas pendientes")}` : ""}</div>
                            <div className="fila" style={{ gap: "0.25rem", marginTop: "0.25rem" }}>{user.areas.map((area) => <span key={area.id} className="sello gris">{area.name}</span>)}</div>
                        </div>
                        <div className="fila">
                            <button className="boton chico" type="button" onClick={() => setEditing(user)}>Editar</button>
                            {user.id !== me.id && <button className="boton chico" type="button" disabled={toggle.isPending} onClick={() => toggle.mutate(user)}>{user.active ? "Quitar acceso" : "Dar acceso"}</button>}
                            {user.id !== me.id && <button className="boton chico peligro" type="button" onClick={() => setRemoving(user)}>Eliminar</button>}
                        </div>
                    </li>
                ))}
            </ul>
            {editing && <UserModal user={editing === "new" ? undefined : editing} areas={areas} onClose={() => setEditing(null)} />}
            {removing && (
                <Confirm title={`Eliminar a ${removing.name}`} action="Eliminar" danger busy={remove.isPending} onClose={() => setRemoving(null)} onConfirm={() => remove.mutate(removing)}>
                    <p>Sólo se puede eliminar a quien nunca tuvo tareas. Si ya aparece en la bitácora, usa “Quitar acceso”: conserva su historial y ya no podrá entrar.</p>
                </Confirm>
            )}
        </>
    );
}

// ---------- Áreas ----------

function AreaModal({ area, areas, onClose }: { area?: ManagedArea; areas: ManagedArea[]; onClose: () => void }) {
    const [name, setName] = useState(area?.name ?? "");
    const [code, setCode] = useState(area?.code ?? "");
    const [copyFrom, setCopyFrom] = useState("");
    const locked = Boolean(area && area.incidents > 0);
    const save = useAction(
        () => (area
            ? api.patch(`/areas/${area.id}`, locked ? { name } : { name, code })
            : api.post("/areas", { name, code, copyFromAreaId: copyFrom ? Number(copyFrom) : null })),
        [["areas"], ["catalogs"], ["me"], ["users"]],
        () => { toast(area ? "Área guardada" : "Área creada"); dismiss(onClose); },
    );
    return (
        <Modal title={area ? `Editar ${area.name}` : "Nueva área"} onClose={onClose} footer={<button className="boton principal" form="area" disabled={save.isPending}>{area ? "Guardar área" : "Crear área"}</button>}>
            <form id="area" className="pila" onSubmit={(event) => { event.preventDefault(); save.mutate(undefined); }}>
                <Field label="Nombre"><input className="entrada" value={name} onChange={(event) => setName(event.target.value)} placeholder="Ej. Tintorería" required autoFocus /></Field>
                <Field label="Prefijo de folio" hint={locked ? "Ya tiene folios emitidos; no se puede cambiar." : "De 2 a 6 letras o números. Sus folios serán como TIN-0001."}>
                    <input className="entrada" value={code} disabled={locked} maxLength={6} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="TIN" autoCapitalize="characters" required />
                </Field>
                {!area && (
                    <Field label="Empezar con el catálogo de" hint="Copia categorías, acciones, departamentos y ajustes. Después cada área los maneja por separado.">
                        <select className="entrada" value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
                            <option value="">Catálogo vacío</option>
                            {areas.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                        </select>
                    </Field>
                )}
            </form>
        </Modal>
    );
}

function AreasTab() {
    const { areas: mine, select } = useArea();
    const navigate = useNavigate();
    const { data: areas } = useQuery({ queryKey: ["areas", "list"], queryFn: () => api.get<ManagedArea[]>("/areas") });
    const [editing, setEditing] = useState<ManagedArea | "new" | null>(null);
    const toggle = useAction((area: ManagedArea) => api.patch(`/areas/${area.id}`, { active: !area.active }), [["areas"], ["me"]]);
    if (!areas) return <Loading />;
    return (
        <>
            <div className="fila entre" style={{ marginBottom: "0.75rem" }}>
                <p className="suave">Cada área tiene sus catálogos, grupos, bandeja, incidencias y tareas.</p>
                <button className="boton principal" type="button" onClick={() => setEditing("new")}>Nueva área</button>
            </div>
            <ul className="lista panel plano">
                {areas.map((area) => (
                    <li key={area.id} className="fila entre">
                        <div className="fila crece" style={{ flexWrap: "nowrap" }}>
                            <span className="insignia">{area.code}</span>
                            <div className="crece">
                                <strong>{area.name}</strong> {!area.active && <span className="sello gris">Inactiva</span>}
                                <div className="chico suave">
                                    {plural(area.incidents, "incidencia", "incidencias")}, {plural(area.groups, "grupo", "grupos")}, {plural(area.users, "persona", "personas")}, {plural(area.categories, "categoría", "categorías")}, {plural(area.actionTypes, "acción", "acciones")}
                                </div>
                            </div>
                        </div>
                        <div className="fila">
                            {area.active && mine.some((item) => item.id === area.id) && <button className="boton chico" type="button" onClick={() => { select(area.id); navigate("/config/catalogos"); }}>Catálogos</button>}
                            <button className="boton chico" type="button" onClick={() => setEditing(area)}>Editar</button>
                            <button className="boton chico" type="button" disabled={toggle.isPending} onClick={() => toggle.mutate(area)}>{area.active ? "Desactivar" : "Activar"}</button>
                        </div>
                    </li>
                ))}
            </ul>
            {editing && <AreaModal area={editing === "new" ? undefined : editing} areas={areas} onClose={() => setEditing(null)} />}
        </>
    );
}

// ---------- Catálogos ----------

const KINDS = [
    { kind: "categories", key: "categories", label: "Categorías", one: "categoría", global: false, help: "De esta área. Para clasificar las incidencias y saber cuál ocurre más." },
    { kind: "action-types", key: "actionTypes", label: "Acciones", one: "acción", global: false, help: "De esta área. Lo que se le puede pedir a supervisión: capacitar, retroalimentar, aplicar un protocolo…" },
    { kind: "departments", key: "departments", label: "Departamentos", one: "departamento", global: false, help: "De esta área. Dónde ocurre la incidencia." },
    { kind: "clients", key: "clients", label: "Clientes", one: "cliente", global: true, help: "Compartidos por todas las áreas. Si uno aparece escrito de dos formas, únelos." },
] as const;

function MergeModal({ kind, item, options, onClose, url }: { kind: string; item: Named; options: Named[]; onClose: () => void; url?: string }) {
    const [intoId, setIntoId] = useState("");
    const merge = useAction(() => api.post(url ?? `/catalogs/${kind}/${item.id}/merge`, { intoId: Number(intoId) }), [["catalogs"], ["incidents"]], () => { toast("Registros unidos"); dismiss(onClose); });
    return (
        <Modal title={`Unir “${item.name}” con otro`} onClose={onClose} footer={<><button className="boton principal" type="button" disabled={!intoId || merge.isPending} onClick={() => merge.mutate(undefined)}>Unir</button></>}>
            <div className="pila">
                <p>Todo lo que hoy dice “{item.name}” pasará al que elijas, y “{item.name}” desaparecerá. No se puede deshacer.</p>
                <Field label="Unir con">
                    <select className="entrada" value={intoId} onChange={(event) => setIntoId(event.target.value)}>
                        <option value="">Elige…</option>
                        {options.filter((option) => option.id !== item.id).map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
                    </select>
                </Field>
            </div>
        </Modal>
    );
}

function CatalogList({ config, catalogs }: { config: (typeof KINDS)[number]; catalogs: Catalogs }) {
    const me = useUser();
    // Los clientes son de toda la app: cualquier admin agrega, sólo un súper los reordena.
    const canManage = !config.global || me.isSuperAdmin;
    const items = catalogs[config.key];
    const [name, setName] = useState("");
    const [renaming, setRenaming] = useState<Named | null>(null);
    const [merging, setMerging] = useState<Named | null>(null);
    const refresh = [["catalogs"], ["incidents"]];
    const add = useAction(() => api.post(`/catalogs/${config.kind}`, { name }), refresh, () => { setName(""); toast(`Se agregó la ${config.one}`.replace("la cliente", "el cliente").replace("la departamento", "el departamento")); });
    const patch = useAction(({ id, ...body }: { id: number; name?: string; active?: boolean }) => api.patch(`/catalogs/${config.kind}/${id}`, body), refresh, () => dismiss(() => setRenaming(null)));
    const remove = useAction((id: number) => api.delete(`/catalogs/${config.kind}/${id}`), refresh, () => toast("Eliminado"));

    return (
        <div className="pila">
            <p className="suave">{config.help}</p>
            <form className="fila" onSubmit={(event) => { event.preventDefault(); if (name.trim()) add.mutate(undefined); }}>
                <input className="entrada crece" style={{ width: "auto" }} value={name} onChange={(event) => setName(event.target.value)} placeholder={`Nombre de la nueva ${config.one}`.replace("la nueva cliente", "l nuevo cliente").replace("la nueva departamento", "l nuevo departamento")} aria-label="Nombre" maxLength={120} />
                <button className="boton principal" disabled={add.isPending || !name.trim()}>Agregar</button>
            </form>
            {items.length === 0 ? <div className="panel"><Empty title={`Aún no hay ${config.label.toLowerCase()}`}>Agrega la primera arriba.</Empty></div> : (
                <ul className="lista panel plano">
                    {items.map((item) => (
                        <li key={item.id} className="fila entre">
                            <span className="crece">{item.name} {!item.active && <span className="sello gris">Inactivo</span>}</span>
                            {canManage && (
                                <span className="fila">
                                    <button className="boton chico" type="button" onClick={() => setRenaming(item)}>Renombrar</button>
                                    <button className="boton chico" type="button" onClick={() => setMerging(item)}>Unir</button>
                                    <button className="boton chico" type="button" onClick={() => patch.mutate({ id: item.id, active: !item.active })}>{item.active ? "Desactivar" : "Activar"}</button>
                                    <button className="boton chico peligro" type="button" onClick={() => remove.mutate(item.id)}>Eliminar</button>
                                </span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {renaming && (
                <Modal title="Renombrar" onClose={() => setRenaming(null)} footer={<><button className="boton principal" form="renombrar" disabled={patch.isPending}>Guardar nombre</button></>}>
                    <form id="renombrar" onSubmit={(event) => { event.preventDefault(); patch.mutate({ id: renaming.id, name: renaming.name }); }}>
                        <Field label="Nombre"><input className="entrada" value={renaming.name} onChange={(event) => setRenaming({ ...renaming, name: event.target.value })} autoFocus required /></Field>
                    </form>
                </Modal>
            )}
            {merging && <MergeModal kind={config.kind} item={merging} options={items} onClose={() => setMerging(null)} />}
        </div>
    );
}

/**
 * Personas atendidas: se crean solas al registrar el seguimiento de una tarea.
 * Aquí se corrige cómo se escriben, se unen duplicados y se ocultan las que no
 * son personas, para que el conteo de quién recibe más seguimiento sea fiel.
 */
function SubjectList() {
    const { data: items } = useSubjects(true);
    const [renaming, setRenaming] = useState<Subject | null>(null);
    const [merging, setMerging] = useState<Subject | null>(null);
    const refresh = [["catalogs"], ["incidents"], ["tasks"]];
    const patch = useAction(({ id, ...body }: { id: number; name?: string; active?: boolean }) => api.patch(`/subjects/${id}`, body), refresh, () => dismiss(() => setRenaming(null)));
    if (!items) return <Loading />;
    return (
        <div className="pila">
            <p className="suave">
                De esta área. Se agregan solas cuando supervisión registra a quién atendió. Si alguien aparece escrito de dos formas, únelas;
                si algo no es una persona (por ejemplo, “Cliente”), ocúltalo y deja de sugerirse y de contarse en indicadores.
            </p>
            {items.length === 0 ? <div className="panel"><Empty title="Aún no hay personas atendidas">Aparecen al registrar el seguimiento de una tarea.</Empty></div> : (
                <ul className="lista panel plano">
                    {items.map((item) => (
                        <li key={item.id} className="fila entre">
                            <span className="crece">
                                {item.name} {!item.active && <span className="sello gris">Oculta</span>}
                                <span className="chico suave"> · {item.uses === 1 ? "1 vez" : `${item.uses} veces`}</span>
                            </span>
                            <span className="fila">
                                <button className="boton chico" type="button" onClick={() => setRenaming(item)}>Renombrar</button>
                                <button className="boton chico" type="button" onClick={() => setMerging(item)}>Unir</button>
                                <button className="boton chico" type="button" onClick={() => patch.mutate({ id: item.id, active: !item.active })}>{item.active ? "Ocultar" : "Mostrar"}</button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {renaming && (
                <Modal title="Renombrar" onClose={() => setRenaming(null)} footer={<><button className="boton principal" form="renombrar-persona" disabled={patch.isPending}>Guardar nombre</button></>}>
                    <form id="renombrar-persona" onSubmit={(event) => { event.preventDefault(); patch.mutate({ id: renaming.id, name: renaming.name }); }}>
                        <Field label="Nombre"><input className="entrada" value={renaming.name} maxLength={60} onChange={(event) => setRenaming({ ...renaming, name: event.target.value })} autoFocus required /></Field>
                    </form>
                </Modal>
            )}
            {merging && <MergeModal kind="subjects" url={`/subjects/${merging.id}/merge`} item={merging} options={items} onClose={() => setMerging(null)} />}
        </div>
    );
}

function CatalogsTab() {
    const { isAll } = useArea();
    if (isAll) return <ChooseArea what="sus catálogos" />;
    return <CatalogsBody />;
}

function CatalogsBody() {
    const { data: catalogs } = useCatalogs();
    const [kind, setKind] = useState<(typeof KINDS)[number]["kind"] | "subjects">("categories");
    const { data: subjects } = useSubjects(true);
    if (!catalogs) return <Loading />;
    const config = KINDS.find((item) => item.kind === kind);
    return (
        <>
            <div className="fila" style={{ marginBottom: "1rem" }}>
                {KINDS.map((item) => (
                    <button key={item.kind} className={`boton chico ${item.kind === kind ? "principal" : ""}`} type="button" aria-pressed={item.kind === kind} onClick={() => setKind(item.kind)}>
                        {item.label} ({catalogs[item.key].length})
                    </button>
                ))}
                <button className={`boton chico ${kind === "subjects" ? "principal" : ""}`} type="button" aria-pressed={kind === "subjects"} onClick={() => setKind("subjects")}>
                    Personas atendidas{subjects ? ` (${subjects.length})` : ""}
                </button>
            </div>
            {config ? <CatalogList key={kind} config={config} catalogs={catalogs} /> : <SubjectList />}
        </>
    );
}

// ---------- WhatsApp ----------

const STATE: Record<WhatsAppStatus["state"], { label: string; tone: string; help: string }> = {
    open: { label: "Conectado", tone: "verde", help: "El número del sistema está enlazado y registrando los grupos monitoreados." },
    connecting: { label: "Esperando el código QR", tone: "ambar", help: "Escanea el código con el teléfono del sistema para terminar de enlazarlo." },
    close: { label: "Desconectado", tone: "rojo", help: "Los mensajes de los grupos NO se están registrando. Vuelve a enlazar el teléfono." },
    unknown: { label: "Sin respuesta de Evolution", tone: "ambar", help: "No pudimos preguntarle a Evolution API. Revisa que el servicio esté encendido." },
    not_configured: { label: "Sin enlazar", tone: "gris", help: "Todavía no se ha enlazado ningún teléfono." },
};

function WhatsApp() {
    const { data: status } = useQuery({ queryKey: ["whatsapp", "status"], queryFn: () => api.get<WhatsAppStatus>("/whatsapp/status"), refetchInterval: 20_000 });
    const { data: groups } = useQuery({ queryKey: ["catalogs", "groups"], queryFn: () => api.get<ManagedGroup[]>("/whatsapp/groups") });
    const { data: areas } = useQuery({ queryKey: ["areas", "list"], queryFn: () => api.get<ManagedArea[]>("/areas") });
    const [qr, setQr] = useState<string | null>(null);
    const [merging, setMerging] = useState<Named | null>(null);
    const [confirmLogout, setConfirmLogout] = useState(false);

    const connect = useAction(() => api.post<{ state: string; qr: string | null }>("/whatsapp/connect"), [["whatsapp"]], (result) => {
        setQr(result.qr);
        if (!result.qr) toast("El teléfono ya está enlazado");
    });
    const logout = useAction(() => api.post("/whatsapp/logout"), [["whatsapp"]], () => { setConfirmLogout(false); setQr(null); toast("Teléfono desenlazado"); });
    const sync = useAction(() => api.post<{ found: number; added: number; linked: number }>("/whatsapp/groups/sync"), [["catalogs"]], (result) =>
        toast(`${plural(result.found, "grupo encontrado", "grupos encontrados")}: ${result.added} nuevos, ${result.linked} enlazados con los del Excel`));
    const change = useAction(({ id, ...body }: { id: number; monitored?: boolean; areaId?: number | null }) => api.patch(`/whatsapp/groups/${id}`, body), [["catalogs"], ["whatsapp"], ["reports"]]);
    const remove = useAction((id: number) => api.delete(`/whatsapp/groups/${id}`), [["catalogs"]], () => toast("Grupo eliminado"));

    // Evolution renueva el QR cada tanto y avisa cuando el teléfono queda enlazado.
    useEffect(() => {
        const onEvent = (event: Event) => {
            const detail = (event as CustomEvent<{ qr?: string; state?: string }>).detail;
            if (detail.qr) setQr(detail.qr);
            if (detail.state === "open") setQr(null);
        };
        window.addEventListener("whatsapp", onEvent);
        return () => window.removeEventListener("whatsapp", onEvent);
    }, []);

    if (!status || !groups || !areas) return <Loading />;
    const state = STATE[status.state];
    const real = groups.filter((chat) => chat.jid);
    const imported = groups.filter((chat) => !chat.jid);
    const activeAreas = areas.filter((area) => area.active);

    return (
        <div className="pila">
            <section className="panel pila">
                <div className="fila entre">
                    <h2>Número del sistema</h2>
                    <span className={`sello ${state.tone}`}>{state.label}</span>
                </div>
                {status.demo ? (
                    <p className="aviso ambar">Modo demostración: no hay un teléfono enlazado. Los reportes se simulan con el botón “Simular reporte” de la bandeja y recorren el mismo camino que un mensaje real.</p>
                ) : !status.configured ? (
                    <p className="aviso ambar">Falta configurar Evolution API en el servidor (EVOLUTION_API_URL y EVOLUTION_API_KEY en el archivo .env).</p>
                ) : (
                    <>
                        <p>{state.help}</p>
                        {status.lastMessageAt && <p className="chico suave">Último mensaje registrado: {fmtWhen(status.lastMessageAt).toLowerCase()}.</p>}
                        {qr && status.state !== "open" && (
                            <div className="pila junta">
                                <img className="qr" src={qr.startsWith("data:") ? qr : `data:image/png;base64,${qr}`} alt="Código QR para enlazar WhatsApp" />
                                <p className="chico">En el teléfono del sistema: WhatsApp, Dispositivos vinculados, Vincular un dispositivo. El código se renueva solo.</p>
                            </div>
                        )}
                        <div className="fila">
                            {status.state !== "open" && <button className="boton principal" type="button" disabled={connect.isPending} onClick={() => connect.mutate(undefined)}>{connect.isPending ? "Generando código…" : qr ? "Generar otro código" : "Enlazar teléfono"}</button>}
                            {status.state === "open" && <button className="boton" type="button" disabled={connect.isPending} onClick={() => connect.mutate(undefined)}>Revisar conexión</button>}
                            {status.state !== "not_configured" && <button className="boton peligro" type="button" onClick={() => setConfirmLogout(true)}>Desenlazar</button>}
                        </div>
                    </>
                )}
            </section>

            <section className="panel plano">
                <div className="fila entre" style={{ padding: "1rem" }}>
                    <div>
                        <h2>Grupos de WhatsApp</h2>
                        <p className="chico suave">Cada grupo pertenece a un área y alimenta su bandeja. El número del sistema debe estar dentro del grupo.</p>
                    </div>
                    <button className="boton" type="button" disabled={sync.isPending || status.state !== "open" || status.demo} onClick={() => sync.mutate(undefined)}>{sync.isPending ? "Buscando…" : "Buscar grupos"}</button>
                </div>
                {real.length === 0 ? <Empty title="Aún no hay grupos">Enlaza el teléfono y pulsa “Buscar grupos”.</Empty> : (
                    <ul className="lista">
                        {real.map((chat) => (
                            <li key={chat.id} className="fila entre">
                                <div className="crece">
                                    <strong>{chat.name}</strong> {chat.monitored && chat.areaId ? <span className="sello verde">Monitoreado</span> : !chat.areaId ? <span className="sello ambar">Sin área</span> : null}
                                    {chat.pending > 0 && <div className="chico suave">{plural(chat.pending, "reporte pendiente", "reportes pendientes")}</div>}
                                </div>
                                <span className="fila controles-grupo">
                                    <select className="entrada selector-chico" aria-label={`Área de ${chat.name}`} value={chat.areaId ?? ""} onChange={(event) => change.mutate({ id: chat.id, areaId: event.target.value ? Number(event.target.value) : null, ...(event.target.value ? {} : { monitored: false }) })}>
                                        <option value="">Sin área</option>
                                        {activeAreas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}
                                    </select>
                                    <label className="interruptor solo">
                                        <span className="sr">Monitorear {chat.name}</span>
                                        <input type="checkbox" role="switch" checked={chat.monitored} disabled={!chat.areaId} onChange={() => change.mutate({ id: chat.id, monitored: !chat.monitored })} />
                                    </label>
                                    {!chat.monitored && chat.incidents === 0 && chat.pending === 0 && <button className="boton chico peligro" type="button" onClick={() => remove.mutate(chat.id)}>Quitar</button>}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            {imported.length > 0 && (
                <section className="panel plano">
                    <div style={{ padding: "1rem" }}>
                        <h2>Grupos que vienen del Excel</h2>
                        <p className="chico suave">Aparecen en las incidencias importadas pero no están enlazados a un grupo real. Al buscar grupos se enlazan solos si se llaman igual; si no, únelos a mano.</p>
                    </div>
                    <ul className="lista">
                        {imported.map((chat) => (
                            <li key={chat.id} className="fila entre">
                                <span>{chat.name}{chat.areaName ? <span className="chico suave"> ({chat.areaName})</span> : null}</span>
                                <button className="boton chico" type="button" disabled={real.length === 0} onClick={() => setMerging(chat)}>Unir con un grupo real</button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {merging && <MergeModal kind="chats" url={`/whatsapp/groups/${merging.id}/merge`} item={merging} options={real} onClose={() => setMerging(null)} />}
            {confirmLogout && (
                <Confirm title="Desenlazar el teléfono" action="Desenlazar" danger busy={logout.isPending} onClose={() => setConfirmLogout(false)} onConfirm={() => logout.mutate(undefined)}>
                    <p>La bitácora dejará de registrar los mensajes de los grupos hasta que vuelvas a escanear el código QR.</p>
                </Confirm>
            )}
        </div>
    );
}

// ---------- Ajustes ----------

function SettingsTab() {
    const { isAll } = useArea();
    if (isAll) return <ChooseArea what="sus ajustes" />;
    return <SettingsBody />;
}

function SettingsBody() {
    const { data } = useSettings();
    const [form, setForm] = useState<AppSettings | null>(null);
    const current = form ?? data;
    const save = useAction((body: AppSettings) => api.patch("/catalogs/settings", body), [["catalogs"]], () => { toast("Ajustes guardados"); setForm(null); });
    if (!current) return <Loading />;
    const number = (key: keyof AppSettings, label: string, hint: string, max: number) => (
        <Field label={label} hint={hint}>
            <input className="entrada" style={{ maxWidth: "8rem" }} type="number" min={1} max={max} value={current[key]} onChange={(event) => setForm({ ...current, [key]: Number(event.target.value) })} required />
        </Field>
    );
    return (
        <form className="panel pila" style={{ maxWidth: "40rem" }} onSubmit={(event) => { event.preventDefault(); save.mutate(current); }}>
            {number("taskDueDays", "Días para atender una tarea", "Es la fecha límite que se propone al asignar. Pasada esa fecha, la tarea se marca atrasada y se avisa a su responsable.", 60)}
            {number("groupingMinutes", "Minutos para juntar mensajes en un reporte", "Las fotos y textos que una persona manda seguidos al mismo grupo se juntan en un solo reporte.", 60)}
            {number("duplicateHours", "Horas para buscar duplicados", "Qué tan atrás se busca si el mismo reporte ya llegó a otro grupo.", 336)}
            <div><button className="boton principal" disabled={save.isPending || !form}>Guardar ajustes</button></div>
        </form>
    );
}

const TABS = [
    { path: "catalogos", label: "Catálogos", element: <CatalogsTab />, superOnly: false },
    { path: "ajustes", label: "Ajustes del área", element: <SettingsTab />, superOnly: false },
    { path: "areas", label: "Áreas", element: <AreasTab />, superOnly: true },
    { path: "personas", label: "Personas", element: <People />, superOnly: true },
    { path: "whatsapp", label: "WhatsApp y grupos", element: <WhatsApp />, superOnly: true },
    { path: "sistema", label: "Sistema", element: <SystemPanel />, superOnly: true },
];

export function Config() {
    const me = useUser();
    const tabs = TABS.filter((item) => !item.superOnly || me.isSuperAdmin);
    const wanted = useParams().tab;
    const tab = tabs.find((item) => item.path === wanted) ?? tabs[0]!;
    return (
        <>
            <div className="titulo"><h1>Configuración</h1></div>
            <nav className="pestanas" aria-label="Configuración">
                {tabs.map((item) => <NavLink key={item.path} to={`/config/${item.path}`} className={item === tab ? "active" : ""} end>{item.label}</NavLink>)}
            </nav>
            {tab.element}
        </>
    );
}
