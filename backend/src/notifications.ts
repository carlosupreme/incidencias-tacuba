// web-push 4 es ESM puro y sólo tiene exportaciones con nombre.
import * as webpush from "web-push";
import { config } from "./config.ts";
import { db } from "./db/database.ts";
import { areaLink } from "./scope.ts";
import { getSetting, setSetting } from "./settings.ts";
import { emitToUser } from "./sse.ts";
import { localDate, nowIso } from "./time.ts";

export interface NotificationInput {
    kind: string;
    title: string;
    body?: string;
    link?: string;
    /** Con la misma clave, el mismo usuario recibe el aviso una sola vez. */
    dedupeKey?: string;
}

// --- Web Push (gratuito: lo entregan Google/Mozilla/Apple, sólo se firma con VAPID) ---

let vapidReady = false;

/** Las llaves se generan solas la primera vez y viven en la base: nada que configurar a mano. */
export function vapidPublicKey(): string {
    let publicKey = getSetting("vapidPublicKey");
    let privateKey = getSetting("vapidPrivateKey");
    if (!publicKey || !privateKey) {
        const keys = webpush.generateVAPIDKeys();
        publicKey = keys.publicKey;
        privateKey = keys.privateKey;
        setSetting("vapidPublicKey", publicKey);
        setSetting("vapidPrivateKey", privateKey);
    }
    if (!vapidReady) {
        webpush.setVapidDetails(config.vapidSubject, publicKey, privateKey);
        vapidReady = true;
    }
    return publicKey;
}

interface SubscriptionRow {
    id: number;
    endpoint: string;
    p256dh: string;
    auth: string;
}

/** Envía el push a todos los dispositivos del usuario. Nunca lanza: un push caído no puede tumbar una aprobación. */
export async function sendPush(userId: number, input: NotificationInput): Promise<number> {
    const subscriptions = db.all<SubscriptionRow>(
        "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?",
        userId,
    );
    if (subscriptions.length === 0) return 0;
    vapidPublicKey();

    const payload = JSON.stringify({ title: input.title, body: input.body ?? "", link: input.link ?? "/" });
    let delivered = 0;
    await Promise.all(
        subscriptions.map(async (sub) => {
            try {
                await webpush.sendNotification(
                    { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                    payload,
                    { TTL: 12 * 3600, urgency: "high" },
                );
                delivered++;
            } catch (error) {
                const status = (error as { statusCode?: number }).statusCode;
                // 404/410: el navegador dio de baja la suscripción; ya no sirve guardarla.
                if (status === 404 || status === 410) db.run("DELETE FROM push_subscriptions WHERE id = ?", sub.id);
                else console.warn(`[push] no se pudo entregar a usuario ${userId}:`, (error as Error).message);
            }
        }),
    );
    return delivered;
}

export function notify(userId: number, input: NotificationInput): boolean {
    const result = db.run(
        `INSERT INTO notifications (user_id, kind, title, body, link, dedupe_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        userId,
        input.kind,
        input.title,
        input.body ?? "",
        input.link ?? "",
        input.dedupeKey ?? null,
        nowIso(),
    );
    if (result.changes === 0) return false;
    emitToUser(userId, "notifications");
    void sendPush(userId, input);
    return true;
}

/** Avisa a los administradores de un área; los de otras áreas no se enteran. */
export function notifyAreaAdmins(areaId: number, input: NotificationInput, exceptUserId?: number) {
    const admins = db.all<{ id: number }>(
        `SELECT u.id FROM users u JOIN user_areas ua ON ua.user_id = u.id
         WHERE u.role = 'admin' AND u.active = 1 AND ua.area_id = ?`,
        areaId,
    );
    for (const admin of admins) if (admin.id !== exceptUserId) notify(admin.id, input);
}

export function notifySuperAdmins(input: NotificationInput) {
    for (const admin of db.all<{ id: number }>("SELECT id FROM users WHERE is_super_admin = 1 AND active = 1")) notify(admin.id, input);
}

// --- Tareas atrasadas ---

/**
 * Un aviso por persona, por área y por día con sus tareas atrasadas, y un
 * resumen a los admins del área. Una tarea en apelación tiene el plazo en
 * pausa y no cuenta. Antes dependía de que alguien se acordara de recordarles.
 */
export function notifyOverdueTasks(now: Date = new Date()): number {
    // No se molesta a nadie de madrugada: el aviso sale a partir de las 8.
    if (now.getHours() < 8) return 0;
    const today = localDate(now);
    const rows = db.all<{ area_id: number; assignee_id: number; name: string; total: number }>(
        `SELECT t.area_id, t.assignee_id, u.name, COUNT(*) AS total
         FROM tasks t JOIN users u ON u.id = t.assignee_id JOIN incidents i ON i.id = t.incident_id
         JOIN areas a ON a.id = t.area_id
         WHERE t.status = 'pendiente' AND t.due_date < ? AND i.status != 'cancelada' AND u.active = 1 AND a.active = 1
         GROUP BY t.area_id, t.assignee_id`,
        today,
    );
    let sent = 0;
    for (const row of rows) {
        const created = notify(row.assignee_id, {
            kind: "overdue",
            title: row.total === 1 ? "Tienes 1 tarea atrasada" : `Tienes ${row.total} tareas atrasadas`,
            body: "Revisa tu bandeja y registra el seguimiento.",
            link: areaLink("/tareas?estado=atrasada", row.area_id),
            dedupeKey: `overdue:${row.area_id}:${today}`,
        });
        if (created) sent++;
    }
    for (const areaId of new Set(rows.map((row) => row.area_id))) {
        const inArea = rows.filter((row) => row.area_id === areaId);
        const total = inArea.reduce((sum, row) => sum + row.total, 0);
        notifyAreaAdmins(areaId, {
            kind: "overdue-summary",
            title: `${total} ${total === 1 ? "tarea atrasada" : "tareas atrasadas"} en total`,
            body: inArea.map((row) => `${row.name}: ${row.total}`).join(", "),
            link: areaLink("/tareas?estado=atrasada", areaId),
            dedupeKey: `overdue-summary:${areaId}:${today}`,
        });
    }
    return sent;
}

export function startOverdueJob() {
    const run = () => {
        try {
            notifyOverdueTasks();
            db.run("DELETE FROM sessions WHERE expires_at < ?", nowIso());
        } catch (error) {
            console.error("[tareas atrasadas]", error);
        }
    };
    setTimeout(run, 15_000).unref();
    setInterval(run, 30 * 60_000).unref();
}
