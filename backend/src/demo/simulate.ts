import fs from "node:fs";
import path from "node:path";
import { config } from "../config.ts";
import { db } from "../db/database.ts";
import { HttpError } from "../errors.ts";
import { handleEvolutionEvent } from "../routes/whatsapp.ts";
import type { DemoReport } from "./samples.ts";

let sequence = 0;

/**
 * Hace "llegar" un reporte de ejemplo. Construye el mismo evento que mandaría
 * Evolution y lo mete por la misma puerta que un mensaje real, así la demo
 * ejercita el camino completo: agrupado, sugerencias, duplicados y avisos.
 */
export async function simulateReport(report: DemoReport, firstAt: Date = new Date(), areaId = 1): Promise<number> {
    const chat =
        db.get<{ jid: string }>("SELECT jid FROM chats WHERE monitored = 1 AND area_id = ? AND name LIKE ? ORDER BY id LIMIT 1", areaId, `${report.chat}%`) ??
        db.get<{ jid: string }>("SELECT jid FROM chats WHERE monitored = 1 AND area_id = ? ORDER BY id LIMIT 1", areaId);
    if (!chat) throw new HttpError(409, "Esta área no tiene grupos monitoreados");

    let stored = 0;
    for (const message of report.messages) {
        const content: Record<string, unknown> = {};
        if (message.photo) {
            const file = path.join(config.demoDir, "fotos", `${message.photo}.jpg`);
            content.imageMessage = { mimetype: "image/jpeg", ...(message.text ? { caption: message.text } : {}) };
            content.base64 = fs.readFileSync(file).toString("base64");
        } else {
            content.conversation = message.text ?? "";
        }
        const result = await handleEvolutionEvent({
            event: "messages.upsert",
            instance: "demo",
            data: {
                key: { remoteJid: chat.jid, fromMe: false, id: `DEMO-${Date.now().toString(36)}-${++sequence}`, participant: `${report.phone}@s.whatsapp.net` },
                pushName: report.name,
                message: content,
                messageTimestamp: Math.floor(firstAt.getTime() / 1000) + (message.after ?? 0),
            },
        });
        if (result.startsWith("guardado")) stored++;
    }
    return stored;
}
