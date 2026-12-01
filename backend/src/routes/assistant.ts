import express, { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import { type AssistantEvent, askAssistant, deleteConversation, getConversation, listConversations } from "../ai/assistant/service.ts";
import { transcribeDictation, normalizeAudioType } from "../ai/assistant/dictation.ts";
import { getAiProvider } from "../ai/infra/index.ts";
import { HttpError } from "../errors.ts";
import { idParam } from "./helpers.ts";

/** El chat de consultas. Lo usa cualquiera, siempre dentro de su propio alcance. */
export const assistantRouter = Router();

const usage = new Map<string, number[]>();
const LIMIT = 40;
const WINDOW_MS = 10 * 60_000;

/** Cada pregunta cuesta dinero: un freno por persona. */
function checkRate(userId: number, what: "chat" | "voz" = "chat") {
    const now = Date.now();
    const key = `${what}:${userId}`;
    const recent = (usage.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= LIMIT) {
        throw new HttpError(429, what === "voz" ? "Hiciste muchos dictados seguidos. Espera unos minutos." : "Hiciste muchas preguntas seguidas. Espera unos minutos.");
    }
    recent.push(now);
    usage.set(key, recent);
}

/** Antes de leer el audio: no vale la pena recibir 25 MB de quien no puede usarlos. */
function dictationAllowed(req: Request, _res: Response, next: NextFunction) {
    if (!getAiProvider()?.speech) throw new HttpError(503, "El dictado no está disponible con el proveedor de IA configurado");
    if (!normalizeAudioType(req.headers["content-type"])) throw new HttpError(415, "Ese formato de audio no es compatible. Usa webm, ogg, m4a, mp3, wav o flac.");
    checkRate(req.user!.id, "voz");
    next();
}

assistantRouter.get("/conversations", (req, res) => {
    res.json(listConversations(req.scope!));
});

assistantRouter.get("/conversations/:id", (req, res) => {
    res.json(getConversation(req.scope!, idParam(req)));
});

assistantRouter.delete("/conversations/:id", (req, res) => {
    deleteConversation(req.scope!, idParam(req));
    res.json({ ok: true });
});

/**
 * Dictado: recibe el audio y devuelve el texto para que la persona lo revise
 * antes de enviarlo. El audio no se guarda; sólo pasa por el proveedor.
 */
assistantRouter.post("/transcribe", dictationAllowed, express.raw({ type: "audio/*", limit: "25mb" }), async (req, res) => {
    const data = req.body as unknown;
    if (!Buffer.isBuffer(data) || data.length === 0) throw new HttpError(400, "No llegó ningún audio");
    const abort = new AbortController();
    res.on("close", () => { if (!res.writableFinished) abort.abort(); });
    const text = await transcribeDictation(req.scope!, { data, mime: normalizeAudioType(req.headers["content-type"])! }, abort.signal);
    res.json({ text });
});

/** Responde en streaming (eventos JSON por línea SSE) para que la respuesta se vea escribirse. */
assistantRouter.post("/messages", async (req, res) => {
    const input = z
        .object({
            conversationId: z.number().int().positive().optional(),
            message: z.string().trim().min(1, "Escribe tu pregunta").max(2000, "La pregunta es demasiado larga"),
        })
        .parse(req.body);
    if (!getAiProvider()) throw new HttpError(503, "El asistente no está configurado en el servidor");
    checkRate(req.user!.id);

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const emit = (event: AssistantEvent) => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const abort = new AbortController();
    res.on("close", () => abort.abort());

    try {
        await askAssistant(req.scope!, input, emit, abort.signal);
    } catch (error) {
        if (!abort.signal.aborted) {
            console.error("[asistente]", (error as Error).message);
            emit({ type: "error", message: error instanceof HttpError ? error.message : "No pude responder en este momento. Inténtalo de nuevo." });
        }
    } finally {
        res.end();
    }
});
