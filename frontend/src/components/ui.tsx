import {
    ArrowUp, Bell, Check, ChartColumn, ChevronLeft, ChevronRight, ChevronsUpDown, CircleUserRound, File, FileText, Flag, Inbox, Layers, ListChecks, MessageCircle, Mic,
    PencilLine, Play, Plus, RotateCw, Scale, Settings, Sparkles, SquarePen, Trash2, X,
    type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link } from "react-router";
import { Toaster, toast as notify } from "sonner";
import { Drawer } from "vaul";
import { fold } from "../format.ts";
import { isReachable, subscribeNetwork } from "../offline/network.ts";
import type { Named, Priority } from "../types.ts";

// --- Iconos (Lucide: trazo uniforme, heredan el color del texto) ---

const ICONS: Record<string, LucideIcon> = {
    bandeja: Inbox, incidencias: FileText, tareas: ListChecks, indicadores: ChartColumn, config: Settings, cuenta: CircleUserRound,
    campana: Bell, mas: Plus, cerrar: X, atras: ChevronLeft, adelante: ChevronRight, play: Play, archivo: File, whatsapp: MessageCircle, chispa: Sparkles,
    apelaciones: Scale, areas: Layers, selector: ChevronsUpDown, regenerar: RotateCw, corregir: PencilLine, apelar: Flag, enviar: ArrowUp, listo: Check, nuevo: SquarePen, borrar: Trash2, microfono: Mic,
};

export function Icon({ name }: { name: string }) {
    const Glyph = ICONS[name] ?? File;
    return <Glyph aria-hidden="true" />;
}

// --- Etiqueta de folio y sellos ---

export function Folio({ folio, to, big, cancelled }: { folio: string; to?: string; big?: boolean; cancelled?: boolean }) {
    const className = `folio${big ? " grande" : ""}${cancelled ? " cancelada" : ""}`;
    return to ? (
        <Link className={className} to={to} aria-label={`Incidencia ${folio}`} onClick={(event) => event.stopPropagation()}>
            {folio}
        </Link>
    ) : (
        <span className={className}>{folio}</span>
    );
}

const PRIORITY: Record<Priority, { label: string; tone: string }> = {
    alta: { label: "Prioridad alta", tone: "rojo" },
    media: { label: "Prioridad media", tone: "ambar" },
    baja: { label: "Prioridad baja", tone: "gris" },
};

export const PriorityBadge = ({ priority }: { priority: Priority }) => (
    <span className={`sello prioridad ${PRIORITY[priority].tone}`}>{PRIORITY[priority].label}</span>
);

export function StatusBadge({ incident }: { incident: { status: string; tasksTotal: number; tasksDone: number; tasksOverdue: number; tasksInReview?: number } }) {
    if (incident.status === "cancelada") return <span className="sello gris">Cancelada</span>;
    if (incident.status === "atendida") return <span className="sello verde">Atendida</span>;
    if (incident.tasksTotal === 0) return <span className="sello ambar">Sin tareas</span>;
    if (incident.tasksOverdue > 0) return <span className="sello rojo">Atrasada</span>;
    if (incident.tasksInReview) return <span className="sello ambar">En apelación</span>;
    return <span className="sello">En seguimiento {incident.tasksDone}/{incident.tasksTotal}</span>;
}

export const names = (items: Named[], empty = "—") => (items.length ? items.map((item) => item.name).join(", ") : empty);

// --- Campos ---

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
    return (
        <label className="campo">
            <span>{label}</span>
            {children}
            {hint && <small>{hint}</small>}
        </label>
    );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
    return (
        <div className="segmentos" role="group" aria-label={label}>
            {options.map((option) => (
                <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
                    {option.label}
                </button>
            ))}
        </div>
    );
}

/** Selección múltiple con buscador: para clientes (son decenas) y departamentos. */
export function MultiSelect({ label, options, value, onChange, placeholder }: { label: string; options: Named[]; value: number[]; onChange: (ids: number[]) => void; placeholder?: string }) {
    const [text, setText] = useState("");
    const [open, setOpen] = useState(false);
    const [cursor, setCursor] = useState(0);
    const root = useRef<HTMLDivElement>(null);
    const listId = useId();

    const selected = value.map((id) => options.find((option) => option.id === id)).filter((option): option is Named => Boolean(option));
    const matches = options.filter((option) => !value.includes(option.id) && fold(option.name).includes(fold(text)));

    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent) => {
            if (!root.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener("pointerdown", close);
        return () => document.removeEventListener("pointerdown", close);
    }, [open]);

    const add = (id: number) => {
        onChange([...value, id]);
        setText("");
        setCursor(0);
    };

    return (
        <div className="campo">
            <span>{label}</span>
            <div className="multi" ref={root}>
                <div className="fichas">
                    {selected.map((option) => (
                        <span className="ficha" key={option.id}>
                            {option.name}
                            <button type="button" aria-label={`Quitar ${option.name}`} onClick={() => onChange(value.filter((id) => id !== option.id))}>×</button>
                        </span>
                    ))}
                    <input
                        role="combobox"
                        aria-label={label}
                        aria-expanded={open}
                        aria-controls={listId}
                        autoComplete="off"
                        value={text}
                        placeholder={selected.length ? "" : placeholder ?? "Escribe para buscar"}
                        onFocus={() => setOpen(true)}
                        onChange={(event) => { setText(event.target.value); setOpen(true); setCursor(0); }}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setCursor((c) => Math.min(c + 1, matches.length - 1)); }
                            else if (event.key === "ArrowUp") { event.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
                            else if (event.key === "Enter" && open && matches[cursor]) { event.preventDefault(); add(matches[cursor].id); }
                            else if (event.key === "Escape") setOpen(false);
                            else if (event.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
                        }}
                    />
                </div>
                {open && (
                    <ul className="opciones" id={listId} role="listbox">
                        {matches.length === 0 && <li className="suave" aria-disabled="true">{options.length === value.length ? "Ya están todos" : "Sin coincidencias"}</li>}
                        {matches.map((option, index) => (
                            <li key={option.id} role="option" aria-selected={index === cursor} onPointerDown={(event) => { event.preventDefault(); add(option.id); }}>
                                {option.name}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}

// --- Hojas y diálogos ---

/**
 * Cierre animado. Quien abre un diálogo lo desmonta cuando termina su tarea
 * ("guardado, cierra"); desmontar de golpe corta la animación de salida. Con
 * `dismiss(onClose)` el diálogo de arriba primero se despide y luego avisa.
 */
const closers: ((then: () => void) => void)[] = [];

export function dismiss(then: () => void) {
    const top = closers.at(-1);
    if (top) top(then);
    else then();
}

function useCloser(close: (then: () => void) => void) {
    const latest = useRef(close);
    latest.current = close;
    useEffect(() => {
        const closer = (then: () => void) => latest.current(then);
        closers.push(closer);
        return () => { closers.splice(closers.indexOf(closer), 1); };
    }, []);
}

interface ModalProps { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }

/** En el teléfono: hoja que sube desde abajo y se cierra arrastrándola (Vaul). */
function Sheet({ title, onClose, children, footer }: ModalProps) {
    const [open, setOpen] = useState(false);
    const after = useRef(onClose);
    const finished = useRef(false);
    const finish = () => {
        if (finished.current) return;
        finished.current = true;
        after.current();
    };
    // Vaul sólo llama onAnimationEnd cuando la persona cierra la hoja (arrastrar, tocar fuera), no
    // cuando la cerramos desde aquí (al guardar, la X). Sin esto, quien abrió la hoja nunca se entera
    // de que se cerró y la siguiente ya no abre. Se espera lo que dura su animación (0.5 s).
    const close = (then: () => void = onClose) => {
        after.current = then;
        setOpen(false);
        setTimeout(finish, 500);
    };
    useEffect(() => setOpen(true), []);
    useCloser(close);

    return (
        <Drawer.Root open={open} onOpenChange={(next) => { if (!next) close(); }} onAnimationEnd={(isOpen) => { if (!isOpen) finish(); }}>
            <Drawer.Portal>
                <Drawer.Overlay className="velo" />
                <Drawer.Content className="hoja" aria-describedby={undefined}>
                    <div className="asa" aria-hidden="true" />
                    <header>
                        <Drawer.Title asChild><h2>{title}</h2></Drawer.Title>
                        <button className="cerrar" type="button" onClick={() => close()} aria-label="Cerrar"><Icon name="cerrar" /></button>
                    </header>
                    <div className="cuerpo">{children}</div>
                    {footer && <footer>{footer}</footer>}
                </Drawer.Content>
            </Drawer.Portal>
        </Drawer.Root>
    );
}

/** Diálogo nativo con salida animada; base del diálogo de escritorio y de la alerta. */
function useDialog(onClose: () => void) {
    const ref = useRef<HTMLDialogElement>(null);
    const close = (then: () => void = onClose) => {
        ref.current?.classList.add("saliendo");
        setTimeout(then, 150);
    };
    useEffect(() => {
        const dialog = ref.current!;
        if (!dialog.open) dialog.showModal();
        return () => dialog.close();
    }, []);
    useCloser(close);
    return { ref, close };
}

function Dialog({ title, onClose, children, footer, wide }: ModalProps) {
    const { ref, close } = useDialog(onClose);
    return (
        <dialog ref={ref} className={`modal${wide ? " ancho" : ""}`} onCancel={(event) => { event.preventDefault(); close(); }} onPointerDown={(event) => { if (event.target === ref.current) close(); }}>
            <div className="caja">
                <header>
                    <h2>{title}</h2>
                    <button className="cerrar" type="button" onClick={() => close()} aria-label="Cerrar"><Icon name="cerrar" /></button>
                </header>
                <div className="cuerpo">{children}</div>
                {footer && <footer>{footer}</footer>}
            </div>
        </dialog>
    );
}

export function Modal(props: ModalProps) {
    const [phone] = useState(() => window.matchMedia("(max-width: 899.98px)").matches);
    return phone ? <Sheet {...props} /> : <Dialog {...props} />;
}

/** Alerta de confirmación, como las del sistema: sólo para lo que no se puede deshacer fácil. */
export function Confirm({ title, children, action, back = "Cancelar", danger, busy, onConfirm, onClose }: { title: string; children: ReactNode; action: string; back?: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
    const { ref, close } = useDialog(onClose);
    return (
        <dialog ref={ref} className="alerta" onCancel={(event) => { event.preventDefault(); close(); }}>
            <div className="caja">
                <div className="texto">
                    <h2>{title}</h2>
                    {children}
                </div>
                <div className="acciones">
                    <button type="button" onClick={() => close()}>{back}</button>
                    <button type="button" className={danger ? "peligro" : ""} disabled={busy} onClick={onConfirm}>{action}</button>
                </div>
            </div>
        </dialog>
    );
}

// --- Mensajes breves (Sonner) ---

export function toast(text: string, error = false) {
    if (error) notify.error(text, { duration: 6000 });
    else notify.success(text);
}

/** Muestra el error de una operación con el mensaje que mandó el servidor. */
export const toastError = (error: unknown) => toast(error instanceof Error ? error.message : "No se pudo completar la operación.", true);

export const Toasts = () => (
    <Toaster
        position="top-center"
        theme="system"
        duration={3200}
        toastOptions={{ style: { borderRadius: 16, fontFamily: "inherit", fontSize: "0.9375rem", border: 0, boxShadow: "0 8px 30px rgb(0 0 0 / 0.16)" } }}
    />
);

export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
    <div className="vacio"><strong>{title}</strong>{children}</div>
);

/** Sin red, lo que no se descargó antes no va a llegar: se dice en vez de girar para siempre. */
export function Loading() {
    const online = useSyncExternalStore(subscribeNetwork, isReachable);
    if (!online) return <div className="vacio"><strong>Sin conexión</strong>Esto no se había descargado en el teléfono. Aparecerá al volver la red.</div>;
    return <div className="vacio" aria-busy="true">Cargando…</div>;
}
