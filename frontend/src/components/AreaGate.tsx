import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { setApiArea } from "../api.ts";
import { AreaContext, useArea, type AreaState } from "../hooks.ts";
import type { User } from "../types.ts";
import { Icon } from "./ui.tsx";

const STORAGE_KEY = "bitacora:area";

function readStored(userId: number): number | "all" | null {
    try {
        const raw = localStorage.getItem(`${STORAGE_KEY}:${userId}`);
        if (raw === "all") return "all";
        return raw ? Number(raw) : null;
    } catch {
        return null;
    }
}

function store(userId: number, area: number | "all") {
    try {
        localStorage.setItem(`${STORAGE_KEY}:${userId}`, String(area));
    } catch {
        // Sin almacenamiento sólo se vuelve a preguntar al entrar.
    }
}

function valid(user: User, wanted: number | "all" | null): number | "all" | null {
    if (wanted === "all") return user.canViewAll ? "all" : null;
    if (wanted !== null && user.areas.some((area) => area.id === wanted)) return wanted;
    return null;
}

/** Decide en qué área se trabaja. Con una sola se entra directo; con varias se elige. */
export function AreaGate({ user, onLogout, children }: { user: User; onLogout: () => void; children: ReactNode }) {
    const location = useLocation();
    const navigate = useNavigate();
    const client = useQueryClient();
    const [selected, setSelected] = useState<number | "all" | null>(() => readStored(user.id));

    // Un aviso puede apuntar a otra área: `?area=3` entra a ella antes de abrir la pantalla.
    const linked = new URLSearchParams(location.search).get("area");
    const fromLink = linked ? valid(user, linked === "all" ? "all" : Number(linked)) : null;
    const effective = fromLink ?? valid(user, selected) ?? (user.areas.length === 1 ? user.areas[0]!.id : null);

    // Se fija antes de pintar a los hijos: sus primeras consultas ya salen con el área correcta.
    setApiArea(effective);

    useEffect(() => {
        if (!linked) return;
        if (fromLink !== null) {
            setSelected(fromLink);
            store(user.id, fromLink);
        }
        const params = new URLSearchParams(location.search);
        params.delete("area");
        const search = params.toString();
        navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true });
    }, [linked]);

    const select = useCallback(
        (area: number | "all") => {
            store(user.id, area);
            setSelected(area);
            setApiArea(area);
            client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "me" });
        },
        [client, user.id],
    );

    const value = useMemo<AreaState>(
        () => ({
            current: effective === "all" || effective === null ? null : user.areas.find((area) => area.id === effective) ?? null,
            isAll: effective === "all",
            areas: user.areas,
            canViewAll: user.canViewAll,
            select,
        }),
        [effective, user.areas, user.canViewAll, select],
    );

    if (user.areas.length === 0) {
        return (
            <div className="entrar">
                <div className="selector-area">
                    <h1>Sin área asignada</h1>
                    <p className="suave">Pide a un administrador que te asigne al menos un área para poder entrar.</p>
                    <button className="boton ancho" type="button" onClick={onLogout}>Cerrar sesión</button>
                </div>
            </div>
        );
    }

    if (effective === null) {
        return (
            <div className="entrar">
                <div className="selector-area">
                    <img className="icono" src="/icon-512.png" alt="" />
                    <div>
                        <h1>Hola, {user.name}</h1>
                        <p className="suave">¿A qué área quieres entrar?</p>
                    </div>
                    <AreaOptions areas={user.areas} canViewAll={user.canViewAll} onPick={select} />
                    <button className="boton texto" type="button" onClick={onLogout}>Cerrar sesión</button>
                </div>
            </div>
        );
    }

    return <AreaContext.Provider value={value}><div key={String(effective)} style={{ display: "contents" }}>{children}</div></AreaContext.Provider>;
}

export function AreaOptions({ areas, canViewAll, current, onPick }: { areas: User["areas"]; canViewAll: boolean; current?: number | "all" | null; onPick: (area: number | "all") => void }) {
    return (
        <ul className="opciones-area">
            {areas.map((area) => (
                <li key={area.id}>
                    <button type="button" aria-current={current === area.id} onClick={() => onPick(area.id)}>
                        <span className="insignia">{area.code}</span>
                        <span className="crece">{area.name}</span>
                        {current === area.id ? <Icon name="listo" /> : <Icon name="adelante" />}
                    </button>
                </li>
            ))}
            {canViewAll && (
                <li>
                    <button type="button" aria-current={current === "all"} onClick={() => onPick("all")}>
                        <span className="insignia todas"><Icon name="areas" /></span>
                        <span className="crece">Todas las áreas</span>
                        {current === "all" ? <Icon name="listo" /> : <Icon name="adelante" />}
                    </button>
                </li>
            )}
        </ul>
    );
}

/** Lo que sólo se hace dentro de un área (bandeja, catálogos) pide elegir una. */
export function ChooseArea({ what }: { what: string }) {
    const { areas, select } = useArea();
    return (
        <div className="panel elige-area">
            <strong>Elige un área para ver {what}</strong>
            <p className="suave">En "Todas las áreas" sólo se consulta; para trabajar entra a una.</p>
            <AreaOptions areas={areas} canViewAll={false} onPick={select} />
        </div>
    );
}
