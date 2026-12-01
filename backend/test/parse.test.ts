import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEvolutionEvent } from "../src/whatsapp/parse.ts";

const group = "120363000000000001@g.us";
const upsert = (data: Record<string, unknown>) => ({ event: "messages.upsert", instance: "incidencias", data });

test("mensaje de texto en un grupo, con remitente LID y teléfono alterno", () => {
    const event = parseEvolutionEvent(
        upsert({
            key: { remoteJid: group, fromMe: false, id: "A1", participant: "99887766@lid", participantAlt: "5219511112222:5@s.whatsapp.net", addressingMode: "lid" },
            pushName: "Paulina",
            message: { conversation: "Cobertor de vertiz llega así a tomboleado" },
            messageType: "conversation",
            messageTimestamp: 1763000000,
        }),
    );
    assert.equal(event.type, "message");
    if (event.type !== "message") return;
    assert.equal(event.message.senderJid, "5219511112222@s.whatsapp.net");
    assert.equal(event.message.senderPhone, "5219511112222");
    assert.equal(event.message.kind, "text");
    assert.equal(event.message.sentAt, "2025-11-13T02:13:20.000Z");
});

test("foto con texto y base64; texto extendido citando otro mensaje", () => {
    const image = parseEvolutionEvent(
        upsert({
            key: { remoteJid: group, fromMe: false, id: "A2", participant: "5219511112222@s.whatsapp.net" },
            pushName: "Paulina",
            message: { imageMessage: { mimetype: "image/jpeg", caption: " Y desilada " }, base64: "aGVsbG8=" },
            messageType: "imageMessage",
            messageTimestamp: "1763000060",
        }),
    );
    assert.ok(image.type === "message" && image.message.kind === "image");
    assert.equal(image.type === "message" && image.message.text, "Y desilada");
    assert.equal(image.type === "message" && image.message.media?.base64, "aGVsbG8=");

    const reply = parseEvolutionEvent(
        upsert({
            key: { remoteJid: group, fromMe: false, id: "A3", participant: "777@lid" },
            message: { extendedTextMessage: { text: "Enterado", contextInfo: { stanzaId: "A2" } } },
            messageType: "extendedTextMessage",
            messageTimestamp: 1763000100,
        }),
    );
    assert.ok(reply.type === "message");
    assert.equal(reply.type === "message" && reply.message.quotedWaId, "A2");
    // Sin teléfono conocido, el LID sirve como identidad estable.
    assert.equal(reply.type === "message" && reply.message.senderJid, "777@lid");
});

test("lo que no es un reporte se ignora", () => {
    const ignored = [
        upsert({ key: { remoteJid: "5219511112222@s.whatsapp.net", fromMe: false, id: "B1" }, message: { conversation: "hola" } }),
        upsert({ key: { remoteJid: group, fromMe: false, id: "B2", participant: "1@lid" }, message: { reactionMessage: { text: "👍" } }, messageType: "reactionMessage" }),
        upsert({ key: { remoteJid: group, fromMe: false, id: "B3", participant: "1@lid" }, message: { stickerMessage: { mimetype: "image/webp" } }, messageType: "stickerMessage" }),
        { event: "contacts.update", data: {} },
    ];
    for (const body of ignored) assert.equal(parseEvolutionEvent(body).type, "ignored");
});

test("edición, conexión y QR", () => {
    const edit = parseEvolutionEvent(
        upsert({
            key: { remoteJid: group, fromMe: false, id: "C1", participant: "1@lid" },
            messageType: "editedMessage",
            message: { editedMessage: { message: { protocolMessage: { key: { id: "A1" }, type: "MESSAGE_EDIT", editedMessage: { conversation: "Texto corregido" } } } } },
        }),
    );
    assert.deepEqual(edit, { type: "edit", waId: "A1", text: "Texto corregido" });
    assert.deepEqual(parseEvolutionEvent({ event: "connection.update", data: { state: "close" } }), { type: "connection", state: "close" });
    assert.deepEqual(parseEvolutionEvent({ event: "CONNECTION_UPDATE", data: { state: "open" } }), { type: "connection", state: "open" });
    assert.deepEqual(parseEvolutionEvent({ event: "qrcode.updated", data: { qrcode: { base64: "data:image/png;base64,xx" } } }), { type: "qr", base64: "data:image/png;base64,xx" });
});
