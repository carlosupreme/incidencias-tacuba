import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { fmtWhen, plural } from "../format.ts";
import { useAction } from "../hooks.ts";
import type { SystemStatus } from "../types.ts";
import { ReleaseNotes, versionLabel } from "./Releases.tsx";
import { Confirm, Loading, toast } from "./ui.tsx";

const RESULT: Record<string, { label: string; tone: string }> = {
    en_curso: { label: "En curso", tone: "ambar" },
    listo: { label: "Lista", tone: "verde" },
    revertido: { label: "Se regresó a la anterior", tone: "ambar" },
    fallo: { label: "No se aplicó", tone: "rojo" },
};

/**
 * Actualizar desde GitHub con un botón. La app sólo deja la solicitud; el
 * servidor (deploy/actualizar.sh) la atiende en menos de un minuto, reconstruye
 * y reinicia. Mientras reinicia, la app deja de responder un momento.
 */
export function SystemPanel() {
    const [confirming, setConfirming] = useState(false);
    const busy = useRef(false);
    const firstCommit = useRef<string | null>(null);
    const { data, isError, refetch } = useQuery({
        queryKey: ["system"],
        queryFn: () => api.get<SystemStatus>("/system"),
        // Mientras hay algo en marcha se pregunta seguido; si no, cada medio minuto.
        refetchInterval: () => (busy.current ? 3000 : 30_000),
        retry: true,
        retryDelay: 3000,
    });
    const working = Boolean(data && (data.running || data.request?.action === "aplicar"));
    busy.current = working || Boolean(data?.request);

    // Cuando la versión cambia, la página tiene que recargarse para traer la app nueva.
    useEffect(() => {
        const commit = data?.version?.commit ?? null;
        if (!commit) return;
        if (firstCommit.current === null) firstCommit.current = commit;
        else if (commit !== firstCommit.current && data?.update?.estado === "listo") {
            toast("La app se actualizó. Recargando…");
            const timer = setTimeout(() => window.location.reload(), 2500);
            return () => clearTimeout(timer);
        }
    }, [data?.version?.commit, data?.update?.estado]);

    const update = useAction(() => api.post("/system/update"), [["system"]], () => {
        setConfirming(false);
        busy.current = true;
        toast("Actualización pedida; empieza en menos de un minuto");
    });
    const check = useAction(() => api.post("/system/check"), [["system"]], () => {
        busy.current = true;
        toast("Buscando cambios en GitHub…");
    });

    if (!data) return isError ? <p className="suave">No se pudo leer el estado del sistema.</p> : <Loading />;

    const last = data.update;
    const result = last?.estado ? RESULT[last.estado] : null;
    const checking = data.request?.action === "revisar";
    const fresh = data.releases.filter((release) => !release.installed);
    const installed = data.releases.filter((release) => release.installed);

    return (
        <div className="pila" style={{ maxWidth: "44rem" }}>
            {isError && working && (
                <div className="aviso">
                    <strong>Reiniciando la app…</strong>
                    <div className="chico">Es normal que deje de responder uno o dos minutos. Esta página sigue esperando.</div>
                </div>
            )}

            <section className="panel pila">
                <h2>Versión instalada</h2>
                {data.version ? (
                    <div>
                        {data.version.nombre && <div className="version-grande">{versionLabel(data.version)}</div>}
                        <strong>{data.version.mensaje}</strong>
                        <div className="chico suave">
                            {data.version.commit} · {fmtWhen(data.version.fecha)}{data.branch ? ` · rama ${data.branch}` : ""}
                        </div>
                    </div>
                ) : <p className="suave">Todavía no se conoce: el actualizador del servidor la anota la primera vez que corre.</p>}
                {data.connected ? (
                    <p className="chico suave">
                        <span className="sello verde">Actualizador conectado</span>{" "}
                        {data.checkedAt ? `Revisó GitHub ${fmtWhen(data.checkedAt).toLowerCase()}`.replace(/\.?$/, ".") : ""}
                    </p>
                ) : (
                    <div className="aviso">
                        <strong>El actualizador del servidor no responde.</strong>
                        <div className="chico">
                            Sin él no se puede actualizar desde aquí. En el servidor, dentro de la carpeta de la Bitácora:
                            <pre className="pre" style={{ margin: "0.375rem 0 0" }}>./deploy/actualizar.sh --instalar</pre>
                        </div>
                    </div>
                )}
                {data.checkError && <p className="chico" style={{ color: "var(--red-text)" }}>{data.checkError}</p>}
            </section>

            <section className="panel pila">
                <h2>Cambios disponibles</h2>
                {data.pendingTotal === 0 ? (
                    <p className="suave">Está al día con GitHub.</p>
                ) : fresh.length > 0 ? (
                    // Con versiones publicadas: cada una con sus notas.
                    <div className="pila">
                        {fresh.map((release) => (
                            <div key={release.name} className="pila junta">
                                <div className="fila"><span className="sello">{release.name}</span><span className="chico suave">Publicada {fmtWhen(release.date).toLowerCase()}</span></div>
                                <ReleaseNotes notes={release.notes} />
                            </div>
                        ))}
                    </div>
                ) : (
                    <>
                        <p>{plural(data.pendingTotal, "cambio nuevo", "cambios nuevos")} en GitHub{data.pendingTotal > data.pending.length ? `; estos son los ${data.pending.length} más recientes` : ""}:</p>
                        <ul className="lista">
                            {data.pending.map((commit) => (
                                <li key={commit.commit}>
                                    <div>{commit.mensaje}</div>
                                    <div className="chico suave">{commit.commit} · {commit.autor} · {fmtWhen(commit.fecha)}</div>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
                <div className="fila">
                    <button className="boton" type="button" disabled={!data.connected || working || checking || check.isPending} onClick={() => check.mutate(undefined)}>
                        {checking ? "Buscando…" : "Buscar cambios"}
                    </button>
                    <button className="boton principal" type="button" disabled={!data.connected || working || data.pendingTotal === 0} onClick={() => setConfirming(true)}>
                        Actualizar ahora
                    </button>
                </div>
            </section>

            {(working || last) && (
                <section className="panel pila">
                    <h2>{working ? "Actualizando" : "Última actualización"}</h2>
                    {data.request?.action === "aplicar" && !data.running && <p>Pedida por {data.request.by}. El servidor empieza en menos de un minuto.</p>}
                    {data.running && last?.paso && <p><strong>{last.paso}…</strong></p>}
                    {result && !working && (
                        <p>
                            <span className={`sello ${result.tone}`}>{result.label}</span> {last?.detalle}
                        </p>
                    )}
                    {last?.inicio && (
                        <p className="chico suave">
                            {last.por ? `Pedida por ${last.por}. ` : ""}Empezó {fmtWhen(last.inicio).toLowerCase()}
                            {last.fin ? `, terminó ${fmtWhen(last.fin).toLowerCase()}` : ""}.
                        </p>
                    )}
                    {last?.registro && last.registro.length > 0 && (
                        <details>
                            <summary className="chico">Ver registro</summary>
                            <pre className="pre chico" style={{ maxHeight: "16rem", overflow: "auto", margin: "0.5rem 0 0" }}>{last.registro.join("\n")}</pre>
                        </details>
                    )}
                </section>
            )}

            {installed.length > 0 && (
                <section className="panel pila">
                    <h2>Historial de versiones</h2>
                    {installed.map((release, index) => (
                        <details key={release.name} open={index === 0}>
                            <summary><strong>{release.name}</strong> <span className="chico suave">· {fmtWhen(release.date).toLowerCase()}</span></summary>
                            <ReleaseNotes notes={release.notes} />
                        </details>
                    ))}
                </section>
            )}

            {confirming && (
                <Confirm title="Actualizar la Bitácora" action="Actualizar" busy={update.isPending} onClose={() => setConfirming(false)} onConfirm={() => update.mutate(undefined)}>
                    <p>
                        {fresh.length ? `Se instala la versión ${fresh[0]!.name}` : `Se instalan ${plural(data.pendingTotal, "el cambio nuevo", "los cambios nuevos")} de GitHub`} y se reinicia la app.
                    </p>
                    <p>Tarda de 2 a 5 minutos. Quien la esté usando verá que deja de responder un momento. Si la versión nueva no arranca, el servidor regresa solo a la anterior.</p>
                </Confirm>
            )}
            <button className="boton texto chico" type="button" style={{ alignSelf: "flex-start" }} onClick={() => void refetch()}>Actualizar esta vista</button>
        </div>
    );
}
