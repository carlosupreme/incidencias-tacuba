import { Router } from "express";
import { z } from "zod";
import { db } from "../db/database.ts";
import { sendPush, vapidPublicKey } from "../notifications.ts";
import { addConnection, emitToUser } from "../sse.ts";
import { nowIso } from "../time.ts";

export const notificationsRouter = Router();

notificationsRouter.get("/", (req, res) => {
    const userId = req.user!.id;
    const items = db.all<{ id: number; kind: string; title: string; body: string; link: string; read_at: string | null; created_at: string }>(
        "SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 60",
        userId,
    );
    res.json({
        unread: db.get<{ total: number }>("SELECT COUNT(*) AS total FROM notifications WHERE user_id = ? AND read_at IS NULL", userId)!.total,
        items: items.map((item) => ({ id: item.id, kind: item.kind, title: item.title, body: item.body, link: item.link, read: item.read_at !== null, createdAt: item.created_at })),
    });
});

notificationsRouter.post("/read", (req, res) => {
    const { ids } = z.object({ ids: z.array(z.number().int().positive()).max(200).optional() }).parse(req.body ?? {});
    const userId = req.user!.id;
    const now = nowIso();
    if (ids) for (const id of ids) db.run("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL", now, id, userId);
    else db.run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", now, userId);
    emitToUser(userId, "notifications");
    res.json({ ok: true });
});

/** Canal en vivo: avisa "cambió X" y el navegador vuelve a pedir los datos. */
notificationsRouter.get("/stream", (req, res) => {
    addConnection(req.user!.id, res);
});

// --- Notificaciones push del navegador ---

notificationsRouter.get("/push/key", (_req, res) => {
    res.json({ publicKey: vapidPublicKey() });
});

const subscription = z.object({
    endpoint: z.string().url().startsWith("https://"),
    keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});

notificationsRouter.post("/push/subscribe", (req, res) => {
    const input = subscription.parse(req.body);
    // Un mismo dispositivo pertenece a quien inició sesión en él por última vez.
    db.run(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
        req.user!.id, input.endpoint, input.keys.p256dh, input.keys.auth, nowIso(),
    );
    res.json({ ok: true });
});

notificationsRouter.post("/push/unsubscribe", (req, res) => {
    const { endpoint } = z.object({ endpoint: z.string() }).parse(req.body);
    db.run("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", endpoint, req.user!.id);
    res.json({ ok: true });
});

notificationsRouter.post("/push/test", async (req, res) => {
    const delivered = await sendPush(req.user!.id, {
        kind: "test",
        title: "Notificaciones activadas",
        body: "Así te avisaremos de tareas nuevas y atrasadas.",
        link: "/",
    });
    res.json({ delivered });
});
