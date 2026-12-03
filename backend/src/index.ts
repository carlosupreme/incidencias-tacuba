import path from "node:path";
import { resumeDrafts } from "./ai/drafts.ts";
import { getAiProvider } from "./ai/infra/index.ts";
import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { openDb } from "./db/database.ts";
import { startOverdueJob } from "./notifications.ts";
import { startUpdateWatch } from "./updates.ts";
import { purgeRejectedReports } from "./routes/reports.ts";
import { webhookUrl } from "./settings.ts";
import { evolutionConfigured } from "./whatsapp/evolution.ts";

const db = openDb(path.join(config.dataDir, "bitacora.db"));

const admins = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM users WHERE is_super_admin = 1 AND active = 1")!.total;
if (admins === 0) console.warn("⚠ No hay ningún súper administrador. Crea el primero con: npm run create:admin");
if (config.demo) console.warn("★ MODO DEMOSTRACIÓN: WhatsApp simulado. No usar con datos reales de operación.");
else if (!evolutionConfigured()) console.warn("⚠ Evolution API sin configurar (EVOLUTION_API_URL / EVOLUTION_API_KEY): no entrarán mensajes de WhatsApp.");

const ai = getAiProvider();
console.log(ai ? `IA: ${ai.name} (${ai.model})` : "IA apagada: falta OPENAI_API_KEY; la app funciona con captura manual.");

startOverdueJob();
startUpdateWatch();
resumeDrafts();
setInterval(() => {
    purgeRejectedReports().catch((error) => console.error("[limpieza]", error));
}, 6 * 3_600_000).unref();

const server = createApp().listen(config.port, config.host, () => {
    console.log(`Bitácora de incidencias en http://${config.host}:${config.port}`);
    console.log(`Datos en ${config.dataDir}`);
    console.log(`Webhook para Evolution: ${webhookUrl().replace(/token=.*/, "token=…")}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        server.close(() => {
            db.close();
            process.exit(0);
        });
        // Las conexiones en vivo (SSE) no se cierran solas.
        server.closeAllConnections();
    });
}
