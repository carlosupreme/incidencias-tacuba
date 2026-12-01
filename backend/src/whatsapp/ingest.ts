import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.ts";
import { db } from "../db/database.ts";
import { scheduleDraft } from "../ai/drafts.ts";
import { notifyAreaAdmins } from "../notifications.ts";
import { areaLink } from "../scope.ts";
import { getAreaSettings } from "../settings.ts";
import { emitToAdmins } from "../sse.ts";
import { nowIso } from "../time.ts";
import { downloadMedia } from "./evolution.ts";
import type { IncomingMessage } from "./parse.ts";

const EXTENSIONS: Record<string, string> = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic",
    "video/mp4": "mp4", "video/3gpp": "3gp", "video/quicktime": "mov", "video/webm": "webm",
    "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/wav": "wav",
    "application/pdf": "pdf",
};

export const mediaRoot = () => path.join(config.dataDir, "media");

interface StoredMedia {
    path: string;
    size: number;
    sha256: string;
}

async function storeMedia(message: IncomingMessage): Promise<StoredMedia | null> {
    if (!message.media) return null;
    const base64 = message.media.base64 ?? (await downloadMedia(message.key));
    if (!base64) return null;

    const buffer = Buffer.from(base64, "base64");
    const mime = message.media.mime.split(";")[0]!.trim().toLowerCase();
    const extension = EXTENSIONS[mime] ?? (path.extname(message.media.fileName ?? "").slice(1).replace(/[^a-z0-9]/gi, "") || "bin");
    const folder = message.sentAt.slice(0, 7);
    const relative = path.join(folder, `${message.waId.replace(/[^A-Za-z0-9_-]/g, "")}.${extension}`);

    await fs.mkdir(path.join(mediaRoot(), folder), { recursive: true });
    await fs.writeFile(path.join(mediaRoot(), relative), buffer);
    return { path: relative, size: buffer.length, sha256: crypto.createHash("sha256").update(buffer).digest("hex") };
}

export type IngestResult =
    | { status: "ignored"; reason: string }
    | { status: "stored"; reportId: number; areaId: number; newReport: boolean };

/**
 * Guarda un mensaje de grupo y lo acomoda en su "reporte".
 *
 * En los grupos nadie manda la incidencia en un solo mensaje: suben las fotos y
 * enseguida el texto, o una foto con texto y otra más ("Y deshilada"). Cada
 * mensaje suelto no dice nada; juntos son el reporte. Por eso lo que una misma
 * persona manda de corrido al mismo grupo se junta en uno solo, y el admin
 * puede separarlo si en realidad eran dos cosas.
 */
export async function ingestMessage(message: IncomingMessage): Promise<IngestResult> {
    const chat = db.get<{ id: number; monitored: number; area_id: number | null }>("SELECT id, monitored, area_id FROM chats WHERE jid = ?", message.chatJid);
    if (!chat || !chat.monitored) return { status: "ignored", reason: "grupo no monitoreado" };
    // La conexión es única, pero cada grupo alimenta la bandeja de su área.
    if (chat.area_id === null) return { status: "ignored", reason: "grupo sin área" };
    const areaId = chat.area_id;
    if (db.get("SELECT 1 FROM messages WHERE wa_id = ?", message.waId)) return { status: "ignored", reason: "mensaje repetido" };

    // El archivo se escribe antes de tocar la base: lo de abajo es síncrono y
    // por lo tanto atómico frente a los demás mensajes del mismo álbum.
    const media = await storeMedia(message).catch((error) => {
        console.error("[whatsapp] no se pudo guardar el archivo:", error);
        return null;
    });
    if (message.media && !media && !message.text) console.warn(`[whatsapp] mensaje ${message.waId} quedó sin su archivo`);

    const windowMs = getAreaSettings(areaId).groupingMinutes * 60_000;
    const sentMs = Date.parse(message.sentAt);

    return db.tx(() => {
        if (db.get("SELECT 1 FROM messages WHERE wa_id = ?", message.waId)) return { status: "ignored", reason: "mensaje repetido" } as IngestResult;

        const open = db.get<{ id: number; first_at: string; last_at: string }>(
            `SELECT id, first_at, last_at FROM reports
             WHERE chat_id = ? AND sender_jid = ? AND status = 'pending' AND last_at >= ? AND first_at <= ?
             ORDER BY last_at DESC LIMIT 1`,
            chat.id,
            message.senderJid,
            new Date(sentMs - windowMs).toISOString(),
            new Date(sentMs + windowMs).toISOString(),
        );

        let reportId: number;
        if (open) {
            reportId = open.id;
            db.run(
                "UPDATE reports SET first_at = ?, last_at = ?, sender_name = CASE WHEN ? != '' THEN ? ELSE sender_name END WHERE id = ?",
                message.sentAt < open.first_at ? message.sentAt : open.first_at,
                message.sentAt > open.last_at ? message.sentAt : open.last_at,
                message.senderName,
                message.senderName,
                reportId,
            );
        } else {
            reportId = db.run(
                `INSERT INTO reports (area_id, chat_id, sender_jid, sender_name, sender_phone, first_at, last_at, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                areaId,
                chat.id,
                message.senderJid,
                message.senderName,
                message.senderPhone,
                message.sentAt,
                message.sentAt,
                nowIso(),
            ).id;
        }

        db.run(
            `INSERT INTO messages (wa_id, report_id, kind, text, sent_at, quoted_wa_id, media_path, media_mime, media_name, media_size, media_sha256, sender_jid, sender_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            message.waId,
            reportId,
            message.kind,
            message.text,
            message.sentAt,
            message.quotedWaId,
            media?.path ?? null,
            message.media?.mime ?? null,
            message.media?.fileName ?? null,
            media?.size ?? null,
            media?.sha256 ?? null,
            message.senderJid,
            message.senderName,
        );

        return { status: "stored", reportId, areaId, newReport: !open } as IngestResult;
    });
}

/** Avisa a los admins del área que hay algo por revisar; como mucho un aviso cada 10 minutos. */
export function announceReport(result: IngestResult) {
    if (result.status !== "stored") return;
    emitToAdmins("reports");
    // Cada mensaje nuevo reinicia la espera: la IA trabaja cuando el reporte ya se calmó.
    scheduleDraft(result.reportId);
    if (!result.newReport) return;
    const pending = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM reports WHERE status = 'pending' AND area_id = ?", result.areaId)!.total;
    notifyAreaAdmins(result.areaId, {
        kind: "pending-reports",
        title: pending === 1 ? "Hay 1 reporte por revisar" : `Hay ${pending} reportes por revisar`,
        body: "Llegaron mensajes nuevos de los grupos de WhatsApp.",
        link: areaLink("/bandeja", result.areaId),
        dedupeKey: `pending:${result.areaId}:${Math.floor(Date.now() / 600_000)}`,
    });
}

/** Si alguien corrige su mensaje en WhatsApp, el reporte muestra la versión corregida. */
export function applyEdit(waId: string, text: string): boolean {
    const message = db.get<{ report_id: number; status: string }>(
        "SELECT m.report_id, r.status FROM messages m JOIN reports r ON r.id = m.report_id WHERE m.wa_id = ?",
        waId,
    );
    if (!message) return false;
    db.run("UPDATE messages SET text = ? WHERE wa_id = ?", text, waId);
    emitToAdmins("reports");
    if (message.status === "pending") scheduleDraft(message.report_id);
    return true;
}
