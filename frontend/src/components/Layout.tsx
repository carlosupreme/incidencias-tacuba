import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { api } from "../api.ts";
import { fmtWhen } from "../format.ts";
import { useAction, useArea, useCatalogs, useLiveUpdates, useUser } from "../hooks.ts";
import type { Notice } from "../types.ts";
import { useOfflinePrefetch } from "../offline/prefetch.ts";
import { AreaOptions } from "./AreaGate.tsx";
import { OfflineBar, useOfflineSync } from "./Offline.tsx";
import { WhatsNew } from "./Releases.tsx";
import { Empty, Icon, Modal, dismiss } from "./ui.tsx";

function Bell() {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const location = useLocation();
    const { data } = useQuery({ queryKey: ["notifications"], queryFn: () => api.get<{ unread: number; items: Notice[] }>("/notifications"), refetchInterval: 120_000 });
    const markRead = useAction(() => api.post("/notifications/read", {}), [["notifications"]]);

    useEffect(() => setOpen(false), [location]);
    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
        document.addEventListener("pointerdown", close);
        return () => document.removeEventListener("pointerdown", close);
    }, [open]);

    const unread = data?.unread ?? 0;
    return (
        <div ref={root} style={{ position: "relative" }}>
            <button className="campana" type="button" aria-label={unread ? `Avisos: ${unread} sin leer` : "Avisos"} aria-expanded={open} onClick={() => { setOpen(!open); if (!open && unread) markRead.mutate(undefined); }}>
                <Icon name="campana" />
                {unread > 0 && <span className="globo">{unread > 99 ? "99+" : unread}</span>}
            </button>
            {open && (
                <div className="avisos">
                    {!data?.items.length && <Empty title="Sin avisos">Aquí verás tareas nuevas y atrasadas.</Empty>}
                    {data?.items.map((notice) => (
                        <Link key={notice.id} to={notice.link || "/"} className={notice.read ? "" : "nuevo"}>
                            <strong>{notice.title}</strong>
                            {notice.body && <div className="chico corta">{notice.body}</div>}
                            <div className="chico suave">{fmtWhen(notice.createdAt)}</div>
                        </Link>
                    ))}
                </div>
            )}
        </div>
    );
}

/** Muestra en qué área estás y, si tienes varias, permite cambiar. */
function AreaSwitcher() {
    const { current, isAll, areas, canViewAll, select } = useArea();
    const [open, setOpen] = useState(false);
    const label = isAll ? "Todas las áreas" : current?.name ?? "";
    if (areas.length < 2) return <span className="area-actual"><span className="insignia">{current?.code}</span><span className="nombre">{label}</span></span>;
    return (
        <>
            <button className="area-actual" type="button" aria-label={`Área: ${label}. Cambiar`} onClick={() => setOpen(true)}>
                {isAll ? <span className="insignia todas"><Icon name="areas" /></span> : <span className="insignia">{current?.code}</span>}
                <span className="nombre">{label}</span>
                <Icon name="selector" />
            </button>
            {open && (
                <Modal title="Cambiar de área" onClose={() => setOpen(false)}>
                    <AreaOptions
                        areas={areas}
                        canViewAll={canViewAll}
                        current={isAll ? "all" : current?.id}
                        onPick={(area) => dismiss(() => { setOpen(false); select(area); })}
                    />
                </Modal>
            )}
        </>
    );
}

export function Layout() {
    const user = useUser();
    const admin = user.role === "admin";
    useLiveUpdates();
    useOfflineSync();
    // Sólo el supervisor trabaja sin red: su teléfono descarga de antemano lo que va a necesitar.
    useOfflinePrefetch(!admin);

    const { data: reports } = useQuery({ queryKey: ["reports", "count"], queryFn: () => api.get<{ pending: number }>("/reports/count"), enabled: admin, refetchInterval: 120_000 });
    const { data: requests } = useQuery({ queryKey: ["requests", "count"], queryFn: () => api.get<{ pending: number }>("/requests/count"), enabled: admin, refetchInterval: 120_000 });
    const { data: tasks } = useQuery({ queryKey: ["tasks", "summary"], queryFn: () => api.get<{ pending: number; overdue: number }>("/tasks/summary"), refetchInterval: 120_000 });
    const { data: catalogs } = useCatalogs();

    const badge = (n?: number) => (n ? <span className="globo">{n > 99 ? "99+" : n}</span> : null);
    // En el teléfono la bandeja suma lo que espera decisión: reportes y apelaciones.
    const inbox = (reports?.pending ?? 0) + (requests?.pending ?? 0);

    return (
        <div className="app">
            <header className="encabezado">
                <AreaSwitcher />
                {catalogs?.demo && <span className="demo oculto-chico">Demostración</span>}
                <span className="crece" />
                <span className="quien oculto-movil">{user.name}{user.title ? `, ${user.title}` : ""}</span>
                <Bell />
            </header>
            <nav className="nav" aria-label="Secciones">
                {admin && <NavLink to="/bandeja" className="oculto-movil"><Icon name="bandeja" /><span>Bandeja</span>{badge(reports?.pending)}</NavLink>}
                {admin && <NavLink to="/bandeja" className={({ isActive }) => `solo-movil${isActive || location.pathname === "/apelaciones" ? " active" : ""}`}><Icon name="bandeja" /><span>Bandeja</span>{badge(inbox)}</NavLink>}
                {admin && <NavLink to="/apelaciones" className="oculto-movil"><Icon name="apelaciones" /><span>Apelaciones</span>{badge(requests?.pending)}</NavLink>}
                <NavLink to="/incidencias"><Icon name="incidencias" /><span>Incidencias</span></NavLink>
                <NavLink to="/tareas"><Icon name="tareas" /><span>{admin ? "Tareas" : "Mis tareas"}</span>{badge(admin ? tasks?.overdue : tasks?.pending)}</NavLink>
                {catalogs?.ai && <NavLink to="/asistente"><Icon name="chispa" /><span>Asistente</span></NavLink>}
                {/* En el teléfono, el admin la encuentra en "Más"; el supervisor tiene lugar en la barra. */}
                <NavLink to="/indicadores" className={admin ? "oculto-movil" : ""}><Icon name="indicadores" /><span>Indicadores</span></NavLink>
                {admin && <NavLink to="/config" className="oculto-movil"><Icon name="config" /><span>Configuración</span></NavLink>}
                <NavLink to="/cuenta" className="pie"><Icon name="cuenta" /><span>Mi cuenta</span></NavLink>
                <NavLink to="/cuenta" className="solo-movil"><Icon name="cuenta" /><span>{admin ? "Más" : "Cuenta"}</span></NavLink>
            </nav>
            <main className="contenido"><OfflineBar /><Outlet /></main>
            {admin && <WhatsNew />}
        </div>
    );
}
