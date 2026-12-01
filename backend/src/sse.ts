import type { Response } from "express";
import { db } from "./db/database.ts";

/**
 * Avisos en vivo al navegador (Server-Sent Events).
 *
 * Sólo viaja "algo cambió en X"; el navegador vuelve a pedir los datos por la
 * API normal. Así no hay dos caminos por los que un dato pueda llegar distinto.
 */
const connections = new Map<number, Set<Response>>();

export function addConnection(userId: number, res: Response) {
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
    });
    res.write("retry: 5000\n\n");

    let set = connections.get(userId);
    if (!set) connections.set(userId, (set = new Set()));
    set.add(res);

    const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
    res.on("close", () => {
        clearInterval(heartbeat);
        set.delete(res);
        if (set.size === 0) connections.delete(userId);
    });
}

export type Topic = "reports" | "incidents" | "tasks" | "requests" | "notifications" | "whatsapp" | "catalogs" | "areas";

function send(userId: number, topic: Topic, data: unknown) {
    const payload = `event: ${topic}\ndata: ${JSON.stringify(data ?? {})}\n\n`;
    for (const res of connections.get(userId) ?? []) res.write(payload);
}

export function emitToUser(userId: number, topic: Topic, data?: unknown) {
    send(userId, topic, data);
}

export function emitToAll(topic: Topic, data?: unknown) {
    for (const userId of connections.keys()) send(userId, topic, data);
}

export function emitToAdmins(topic: Topic, data?: unknown) {
    if (connections.size === 0) return;
    const admins = new Set(db.all<{ id: number }>("SELECT id FROM users WHERE role = 'admin'").map((u) => u.id));
    for (const userId of connections.keys()) if (admins.has(userId)) send(userId, topic, data);
}

/** Sólo para lo que nadie más debe recibir, como el código QR de WhatsApp. */
export function emitToSuperAdmins(topic: Topic, data?: unknown) {
    if (connections.size === 0) return;
    const supers = new Set(db.all<{ id: number }>("SELECT id FROM users WHERE is_super_admin = 1").map((u) => u.id));
    for (const userId of connections.keys()) if (supers.has(userId)) send(userId, topic, data);
}
