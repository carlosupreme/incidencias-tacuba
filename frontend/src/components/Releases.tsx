import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { api } from "../api.ts";
import { fmtDay } from "../format.ts";
import { useUser } from "../hooks.ts";
import type { InstalledRelease, SystemCommit } from "../types.ts";
import { Modal, dismiss } from "./ui.tsx";

/** "v1.2.0", o "v1.2.0 + 3 cambios" si se instaló algo después de la última versión. */
export function versionLabel(version: Pick<SystemCommit, "nombre" | "adicionales" | "commit"> | null | undefined): string {
    if (!version?.nombre) return version?.commit ?? "";
    return version.adicionales ? `${version.nombre} + ${version.adicionales} ${version.adicionales === 1 ? "cambio" : "cambios"}` : version.nombre;
}

/** Las notas de una versión (Markdown que arma deploy/version.sh con los commits). */
export const ReleaseNotes = ({ notes }: { notes: string }) =>
    notes.trim() ? <div className="notas-version"><Markdown>{notes}</Markdown></div> : <p className="chico suave">Sin notas.</p>;

export const useInstalledRelease = () =>
    useQuery({ queryKey: ["release"], queryFn: () => api.get<InstalledRelease | null>("/release"), staleTime: 10 * 60_000 });

const SEEN_KEY = "bitacora:novedades";

/**
 * Al entrar después de una actualización, los admins ven una vez qué trae la
 * versión nueva. La primera vez que alguien usa la app sólo se anota la versión:
 * no hay "novedades" para quien no conocía la anterior.
 */
export function WhatsNew() {
    const user = useUser();
    const { data: release } = useInstalledRelease();
    const [open, setOpen] = useState(false);
    const key = `${SEEN_KEY}:${user.id}`;

    useEffect(() => {
        if (!release?.name) return;
        try {
            const seen = localStorage.getItem(key);
            if (!seen) localStorage.setItem(key, release.name);
            else if (seen !== release.name && release.notes.trim()) setOpen(true);
        } catch {
            // Sin almacenamiento no se muestran novedades.
        }
    }, [release?.name, key]);

    if (!open || !release) return null;
    const close = () => {
        try { localStorage.setItem(key, release.name); } catch { /* nada */ }
        setOpen(false);
    };
    return (
        <Modal
            title={`Novedades de la versión ${release.name}`}
            onClose={close}
            footer={<button className="boton principal" type="button" onClick={() => dismiss(close)}>Entendido</button>}
        >
            <div className="pila">
                {release.date && <p className="chico suave">Publicada el {fmtDay(release.date.slice(0, 10))}.</p>}
                <ReleaseNotes notes={release.notes} />
            </div>
        </Modal>
    );
}
