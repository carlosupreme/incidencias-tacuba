import path from "node:path";

// La zona horaria se fija antes de crear cualquier Date: toda la app razona en
// hora local de la planta (fechas límite, "hoy", fechas de la bitácora).
process.env.TZ = process.env.APP_TZ || "America/Mexico_City";

const env = (key: string, fallback = ""): string => process.env[key]?.trim() || fallback;

export const config = {
    port: Number(env("PORT", "3000")),
    host: env("HOST", "0.0.0.0"),
    /** Carpeta con la base de datos y las fotos/videos. Es lo que hay que respaldar. */
    dataDir: path.resolve(env("DATA_DIR", "./data")),
    /** Carpeta del frontend compilado; si existe, el backend lo sirve. */
    webDir: path.resolve(env("WEB_DIR", "../frontend/dist")),
    /** `true` cuando la app se publica por HTTPS (necesario para PWA y push). */
    secureCookies: env("SECURE_COOKIES", "false") === "true",
    sessionDays: Number(env("SESSION_DAYS", "30")),
    evolution: {
        url: env("EVOLUTION_API_URL").replace(/\/+$/, ""),
        apiKey: env("EVOLUTION_API_KEY"),
        instance: env("EVOLUTION_INSTANCE", "incidencias"),
    },
    /** URL con la que Evolution alcanza a este backend (red interna de Docker). */
    webhookBaseUrl: env("WEBHOOK_BASE_URL", "http://localhost:3000").replace(/\/+$/, ""),
    /** Secreto que viaja en la URL del webhook. Vacío: se genera uno y se guarda en la base. */
    webhookToken: env("WEBHOOK_TOKEN"),
    /**
     * Modo demostración: WhatsApp se simula (no hace falta Evolution ni un
     * teléfono) y aparece un botón para "recibir" reportes de ejemplo.
     */
    demo: env("DEMO_MODE", "false") === "true",
    /** Carpeta con las fotos de ejemplo de la demostración. */
    demoDir: path.resolve(env("DEMO_DIR", "../demo")),
    /**
     * Inteligencia artificial. Cambiar de proveedor es cambiar AI_PROVIDER:
     * el resto de la app sólo conoce las interfaces de `ai/ports.ts`.
     */
    ai: {
        provider: env("AI_PROVIDER", "openai").toLowerCase(),
        openaiKey: env("OPENAI_API_KEY"),
        /** Modelo que llena incidencias y recomienda tareas. */
        model: env("AI_MODEL", "gpt-5.4-mini"),
        /** Modelo del asistente con herramientas. */
        chatModel: env("AI_CHAT_MODEL", "gpt-5.4-mini"),
        /** Modelo que convierte en texto lo que se dicta al asistente. */
        transcribeModel: env("AI_TRANSCRIBE_MODEL", "gpt-transcribe"),
        /** Silencio del grupo antes de generar, para no gastar en un reporte que sigue llegando. */
        quietMs: Number(env("AI_QUIET_SECONDS", env("DEMO_MODE") === "true" ? "2" : "30")) * 1000,
    },
    /** Contacto que exige el estándar Web Push (VAPID). */
    vapidSubject: env("VAPID_SUBJECT", "mailto:soporte@example.com"),
};

