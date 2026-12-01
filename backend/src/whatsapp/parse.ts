import type { MediaKey } from "./evolution.ts";
import { normalizeState } from "./evolution.ts";

/**
 * Traduce el webhook de Evolution a lo único que le importa a la bitácora.
 *
 * Es tolerante a propósito (no valida con un esquema estricto): la forma del
 * payload cambia entre versiones de Evolution/Baileys, y un mensaje descartado
 * por un campo de más es una incidencia que nadie verá.
 */

export type MessageKind = "text" | "image" | "video" | "audio" | "document";

export interface IncomingMessage {
    waId: string;
    chatJid: string;
    /** Identidad estable de quien escribió (teléfono si se conoce; si no, su LID). */
    senderJid: string;
    senderPhone: string | null;
    senderName: string;
    kind: MessageKind;
    text: string;
    sentAt: string;
    quotedWaId: string | null;
    media: { mime: string; fileName: string | null; base64: string | null } | null;
    key: MediaKey;
}

export type ParsedEvent =
    | { type: "message"; message: IncomingMessage }
    | { type: "edit"; waId: string; text: string }
    | { type: "connection"; state: ReturnType<typeof normalizeState> }
    | { type: "qr"; base64: string }
    | { type: "ignored"; reason: string };

type Json = Record<string, any>;

const WRAPPERS = ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension", "documentWithCaptionMessage"];

/** WhatsApp envuelve algunos mensajes (temporales, "ver una vez", documento con texto). */
function unwrap(message: Json): Json {
    let current = message;
    for (let i = 0; i < 4; i++) {
        const wrapper = WRAPPERS.find((name) => current?.[name]?.message);
        if (!wrapper) break;
        current = current[wrapper].message;
    }
    return current;
}

const phoneOf = (jid: string | undefined): string | null =>
    jid && jid.includes("@s.whatsapp.net") ? jid.split("@")[0]!.split(":")[0]! : null;

function textOf(content: Json): string {
    return String(content.conversation ?? content.extendedTextMessage?.text ?? "").trim();
}

function parseEdit(inner: Json): { waId: string; text: string } | null {
    const protocol = inner.editedMessage?.message?.protocolMessage ?? inner.protocolMessage;
    const edited = protocol?.editedMessage;
    if (!protocol?.key?.id || !edited) return null;
    const content = unwrap(edited);
    const text =
        textOf(content) ||
        String(content.imageMessage?.caption ?? content.videoMessage?.caption ?? content.documentMessage?.caption ?? "").trim();
    return { waId: String(protocol.key.id), text };
}

export function parseEvolutionEvent(body: Json): ParsedEvent {
    const event = String(body?.event ?? "").toLowerCase().replace(/_/g, ".");
    const data: Json = body?.data ?? {};

    if (event === "connection.update") return { type: "connection", state: normalizeState(data.state) };

    if (event === "qrcode.updated") {
        const base64 = data.qrcode?.base64;
        return base64 ? { type: "qr", base64: String(base64) } : { type: "ignored", reason: "QR sin imagen" };
    }

    if (event !== "messages.upsert") return { type: "ignored", reason: `evento ${event || "desconocido"}` };

    const key: Json = data.key ?? {};
    const chatJid = String(key.remoteJid ?? "");
    if (!chatJid.endsWith("@g.us")) return { type: "ignored", reason: "no es un grupo" };
    if (!key.id || !data.message) return { type: "ignored", reason: "mensaje sin contenido" };

    const outer: Json = data.message;
    const inner = unwrap(outer);

    const edit = parseEdit(inner);
    if (edit) return { type: "edit", ...edit };

    // En grupos, quien escribe viene en `participant`. Con el direccionamiento
    // LID de WhatsApp ese campo es un identificador opaco y el teléfono real
    // llega en `participantAlt`.
    const participant: string = key.participantAlt || key.participantPn || key.participant || data.participant || "";
    const fromMe = Boolean(key.fromMe);
    const senderPhone = phoneOf(key.participantAlt) ?? phoneOf(key.participantPn) ?? phoneOf(key.participant);
    const senderJid = fromMe ? "me" : senderPhone ? `${senderPhone}@s.whatsapp.net` : participant;
    if (!senderJid) return { type: "ignored", reason: "mensaje sin remitente" };

    let kind: MessageKind;
    let text = "";
    let media: IncomingMessage["media"] = null;
    const base64 = typeof outer.base64 === "string" && outer.base64.length > 0 ? outer.base64 : null;

    if (inner.imageMessage) {
        kind = "image";
        text = String(inner.imageMessage.caption ?? "");
        media = { mime: inner.imageMessage.mimetype ?? "image/jpeg", fileName: null, base64 };
    } else if (inner.videoMessage || inner.ptvMessage) {
        const video = inner.videoMessage ?? inner.ptvMessage;
        kind = "video";
        text = String(video.caption ?? "");
        media = { mime: video.mimetype ?? "video/mp4", fileName: null, base64 };
    } else if (inner.audioMessage) {
        kind = "audio";
        media = { mime: inner.audioMessage.mimetype ?? "audio/ogg", fileName: null, base64 };
    } else if (inner.documentMessage) {
        kind = "document";
        text = String(inner.documentMessage.caption ?? "");
        media = {
            mime: inner.documentMessage.mimetype ?? "application/octet-stream",
            fileName: inner.documentMessage.fileName ?? inner.documentMessage.title ?? null,
            base64,
        };
    } else if (textOf(inner)) {
        kind = "text";
        text = textOf(inner);
    } else {
        // Reacciones, stickers, encuestas, avisos de grupo, el contenedor de un álbum…
        return { type: "ignored", reason: `tipo ${data.messageType ?? "desconocido"}` };
    }

    const timestamp = Number(data.messageTimestamp);
    const contextInfo: Json | undefined =
        data.contextInfo ?? inner.extendedTextMessage?.contextInfo ?? inner.imageMessage?.contextInfo ?? inner.videoMessage?.contextInfo;
    const pushName = String(data.pushName ?? "").trim();

    return {
        type: "message",
        message: {
            waId: String(key.id),
            chatJid,
            senderJid,
            senderPhone,
            // Evolution pone "Você" como nombre cuando el mensaje sale del propio número.
            senderName: fromMe ? "Número del sistema" : pushName,
            kind,
            text: text.trim(),
            sentAt: new Date(Number.isFinite(timestamp) && timestamp > 0 ? timestamp * 1000 : Date.now()).toISOString(),
            quotedWaId: contextInfo?.stanzaId ? String(contextInfo.stanzaId) : null,
            media,
            key: { id: String(key.id), remoteJid: chatJid, fromMe, ...(key.participant ? { participant: String(key.participant) } : {}) },
        },
    };
}
