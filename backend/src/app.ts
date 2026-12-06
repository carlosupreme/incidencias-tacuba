import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth } from "./auth.ts";
import { config } from "./config.ts";
import { HttpError } from "./errors.ts";
import { authRouter } from "./routes/auth.ts";
import { demoRouter } from "./demo/routes.ts";
import { areasRouter } from "./routes/areas.ts";
import { assistantRouter } from "./routes/assistant.ts";
import { catalogsRouter } from "./routes/catalogs.ts";
import { incidentsRouter, mediaRouter } from "./routes/incidents.ts";
import { notificationsRouter } from "./routes/notifications.ts";
import { syncRouter } from "./routes/sync.ts";
import { reportsRouter } from "./routes/reports.ts";
import { requestsRouter } from "./routes/requests.ts";
import { statsRouter } from "./routes/stats.ts";
import { subjectsRouter } from "./routes/subjects.ts";
import { releaseRouter, systemRouter } from "./routes/system.ts";
import { tasksRouter } from "./routes/tasks.ts";
import { usersRouter } from "./routes/users.ts";
import { webhookRouter, whatsappRouter } from "./routes/whatsapp.ts";
import { withScope } from "./scope.ts";

export function createApp() {
    const app = express();
    app.disable("x-powered-by");
    // Detrás de Caddy: la IP real y el esquema https vienen en las cabeceras del proxy.
    app.set("trust proxy", "loopback, linklocal, uniquelocal");

    app.use((_req, res, next) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Referrer-Policy", "same-origin");
        next();
    });

    // El webhook trae fotos y videos en base64: necesita un límite mucho mayor que el resto.
    app.use("/api/webhook", express.json({ limit: "200mb" }), webhookRouter);

    const api = express.Router();
    api.use(express.json({ limit: "1mb" }));
    // Las escrituras sólo aceptan JSON. Junto con la cookie SameSite=Lax, evita que
    // otro sitio abierto en el mismo navegador dispare acciones con la sesión del usuario.
    api.use((req, _res, next) => {
        // Acciones como "reabrir tarea" no llevan cuerpo; el navegador las manda con content-length: 0.
        const hasBody = req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > 0;
        // La única excepción es el dictado, que sube audio. Un formulario de otro sitio tampoco puede mandar ese tipo sin permiso.
        const isDictation = req.path === "/assistant/transcribe" && Boolean(req.is("audio/*"));
        if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && hasBody && !isDictation && !req.is("application/json")) {
            throw new HttpError(415, "Se esperaba JSON");
        }
        next();
    });
    api.get("/health", (_req, res) => res.json({ ok: true }));
    api.use("/auth", authRouter);
    api.use(requireAuth);
    // Lo que es de toda la app o se valida por su cuenta.
    api.use("/users", usersRouter);
    api.use("/areas", areasRouter);
    api.use("/whatsapp", whatsappRouter);
    api.use("/system", systemRouter);
    api.use("/release", releaseRouter);
    api.use("/media", mediaRouter);
    api.use("/notifications", notificationsRouter);
    api.use("/sync", syncRouter);
    // Todo lo demás corre dentro de un área: aquí se aplica el scope.
    api.use("/catalogs", withScope, catalogsRouter);
    api.use("/reports", withScope, reportsRouter);
    api.use("/requests", withScope, requestsRouter);
    api.use("/incidents", withScope, incidentsRouter);
    api.use("/tasks", withScope, tasksRouter);
    api.use("/stats", withScope, statsRouter);
    api.use("/subjects", withScope, subjectsRouter);
    api.use("/assistant", withScope, assistantRouter);
    if (config.demo) api.use("/demo", withScope, demoRouter);
    api.use((_req, _res) => {
        throw new HttpError(404, "Ruta no encontrada");
    });
    app.use("/api", api);

    // Frontend compilado (PWA). En desarrollo lo sirve Vite y esta carpeta no existe.
    const index = path.join(config.webDir, "index.html");
    if (fs.existsSync(index)) {
        app.use(
            express.static(config.webDir, {
                index: false,
                setHeaders(res, file) {
                    // Los archivos con hash no cambian nunca; el resto (index, sw.js, manifest) se revalida siempre.
                    const hashed = file.includes(`${path.sep}assets${path.sep}`);
                    res.setHeader("Cache-Control", hashed ? "public, max-age=31536000, immutable" : "no-cache");
                },
            }),
        );
        app.use((req, res, next) => {
            if (req.method !== "GET" || path.extname(req.path)) return next();
            res.setHeader("Cache-Control", "no-cache");
            res.sendFile(index);
        });
    }

    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (res.headersSent) return;
        if (error instanceof z.ZodError) {
            res.status(400).json({ error: error.issues[0]?.message ?? "Datos inválidos", field: error.issues[0]?.path.join(".") });
            return;
        }
        if (error instanceof HttpError) {
            res.status(error.status).json({ error: error.message });
            return;
        }
        const status = (error as { status?: number }).status;
        if (status === 400 || status === 413) {
            res.status(status).json({ error: status === 413 ? "El contenido es demasiado grande" : "La petición no es JSON válido" });
            return;
        }
        console.error("[error]", error);
        res.status(500).json({ error: "Ocurrió un error inesperado. Inténtalo de nuevo." });
    });

    return app;
}
