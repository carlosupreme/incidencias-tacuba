import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { fmtWhen } from "../format.ts";
import { useUser } from "../hooks.ts";
import type { OutboxOp } from "../offline/outbox.ts";
import { discardOp, startSync, syncNow, useSync } from "../offline/sync.ts";
import type { Task } from "../types.ts";
import { toast } from "./ui.tsx";

/** Lo que este usuario tiene en la cola del teléfono. */
export function useMyOps(): OutboxOp[] {
    const user = useUser();
    return useSync().ops.filter((op) => op.userId === user.id);
}

/** Lo capturado para esta tarea que todavía no llega al servidor. */
export function usePendingOp(task: Task): OutboxOp | undefined {
    return useMyOps().find((op) => op.taskId === task.id);
}

const PENDING_LABEL: Record<OutboxOp["kind"], string> = { complete: "Realizada · por enviar", appeal: "Apelación por enviar", correct: "Corrección por enviar" };

export const PendingBadge = ({ op }: { op: OutboxOp }) => <span className="sello ambar">{op.error ? "No se envió" : PENDING_LABEL[op.kind]}</span>;

/** En la tarjeta: qué se capturó, cuándo, y que se enviará solo. */
export function PendingNote({ op }: { op: OutboxOp }) {
    const payload = op.payload as { subjectNames?: string[]; notes?: string; reason?: string };
    if (op.error) {
        return (
            <div className="aviso rojo chico fila entre">
                <span><strong>No se pudo enviar.</strong> {op.error}</span>
                <button className="boton chico" type="button" onClick={() => void discardOp(op.id)}>Descartar</button>
            </div>
        );
    }
    return (
        <div className="aviso ambar chico">
            <strong>Guardado en este teléfono ({fmtWhen(op.recordedAt).toLowerCase()}).</strong> Se enviará solo cuando haya conexión.
            {payload.subjectNames && <div>Se atendió a: {payload.subjectNames.join(", ")}{payload.notes ? `. ${payload.notes}` : ""}</div>}
            {payload.reason && <div>Motivo: {payload.reason}</div>}
        </div>
    );
}

/** Aviso fijo arriba del contenido: sin red, o con registros por enviar. */
export function OfflineBar() {
    const user = useUser();
    const { online, syncing } = useSync();
    const mine = useMyOps();
    const waiting = mine.filter((op) => !op.error).length;
    const failed = mine.filter((op) => op.error);

    if (online && mine.length === 0) return null;
    return (
        <div className={`aviso chico barra-red ${online ? "" : "ambar"}`} role="status">
            <div className="fila entre">
                <span>
                    {!online && <><strong>Sin conexión.</strong> {user.role === "supervisor" ? "Puedes registrar seguimientos: se guardan en el teléfono y se envían solos al volver la red." : "Lo que ves puede no estar al día."} </>}
                    {waiting > 0 && (online && syncing ? `Enviando ${waiting === 1 ? "1 registro" : `${waiting} registros`}…` : <strong>{waiting === 1 ? "1 registro por enviar." : `${waiting} registros por enviar.`}</strong>)}
                </span>
                {online && waiting > 0 && !syncing && <button className="boton chico" type="button" onClick={() => void syncNow()}>Enviar ahora</button>}
            </div>
            {failed.map((op) => (
                <div key={op.id} className="fila entre">
                    <span><strong>{op.label}: no se pudo enviar.</strong> {op.error}</span>
                    <button className="boton chico" type="button" onClick={() => void discardOp(op.id)}>Descartar</button>
                </div>
            ))}
        </div>
    );
}

/** Arranca la sincronización y avisa lo que se envió en segundo plano. */
export function useOfflineSync() {
    const client = useQueryClient();
    useEffect(() => {
        startSync((results, ops) => {
            const label = (id: string) => ops.find((op) => op.id === id)?.label ?? "Un registro";
            let applied = 0;
            for (const result of results) {
                if (result.status === "applied") applied++;
                else if (result.status === "conflict") toast(`${label(result.id)}: lo que capturaste sin conexión no se aplicó. ${result.message ?? ""}. Quedó en el historial y se avisó al administrador.`, true);
                else if (result.status === "invalid") toast(`${label(result.id)}: ${result.message ?? "no se pudo enviar"}`, true);
            }
            if (applied) toast(applied === 1 ? "Se envió lo que capturaste sin conexión" : `Se enviaron ${applied} registros capturados sin conexión`);
            client.invalidateQueries({ queryKey: ["tasks"] });
            client.invalidateQueries({ queryKey: ["incidents"] });
        });
    }, [client]);
}
