import crypto from "node:crypto";
import { config } from "./config.ts";
import { db } from "./db/database.ts";

/** Ajustes de cada área, con su valor por defecto. */
const DEFAULTS = {
    /** Minutos en que los mensajes seguidos de una persona se juntan en un solo reporte. */
    groupingMinutes: 3,
    /** Días para atender una tarea antes de marcarla atrasada. */
    taskDueDays: 2,
    /** Horas hacia atrás en que se buscan reportes duplicados. */
    duplicateHours: 48,
};

export type AppSettings = typeof DEFAULTS;

export function getSetting(key: string): string | undefined {
    return db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value;
}

export function setSetting(key: string, value: string) {
    db.run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        key,
        value,
    );
}

export function getAreaSettings(areaId: number): AppSettings {
    const result = { ...DEFAULTS };
    for (const row of db.all<{ key: string; value: string }>("SELECT key, value FROM area_settings WHERE area_id = ?", areaId)) {
        const value = Number(row.value);
        if (row.key in DEFAULTS && Number.isFinite(value) && value > 0) result[row.key as keyof AppSettings] = value;
    }
    return result;
}

export function updateAreaSettings(areaId: number, patch: Partial<AppSettings>) {
    for (const key of Object.keys(DEFAULTS) as (keyof AppSettings)[]) {
        const value = patch[key];
        if (value === undefined) continue;
        db.run(
            "INSERT INTO area_settings (area_id, key, value) VALUES (?, ?, ?) ON CONFLICT (area_id, key) DO UPDATE SET value = excluded.value",
            areaId,
            key,
            String(value),
        );
    }
}

/**
 * Secreto del webhook. Si no se fijó por variable de entorno se genera uno y se
 * guarda: así el webhook nunca queda abierto por un descuido de configuración.
 */
export function webhookToken(): string {
    if (config.webhookToken) return config.webhookToken;
    let token = getSetting("webhookToken");
    if (!token) {
        token = crypto.randomBytes(24).toString("base64url");
        setSetting("webhookToken", token);
    }
    return token;
}

/** A dónde debe entregar Evolution los eventos de este backend. */
export const webhookUrl = () => `${config.webhookBaseUrl}/api/webhook/evolution?token=${encodeURIComponent(webhookToken())}`;
