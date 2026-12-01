/** Utilidades de fecha. Todo lo "local" usa la zona fijada en config.ts (process.env.TZ). */

export const nowIso = (): string => new Date().toISOString();

const pad = (n: number) => String(n).padStart(2, "0");

/** Fecha local `YYYY-MM-DD`. */
export function localDate(d: Date = new Date()): string {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Convierte fecha y hora locales a ISO en UTC. */
export function localToIso(date: string, time = "00:00"): string {
    const [y, m, d] = date.split("-").map(Number);
    const [hh, mm] = time.split(":").map(Number);
    return new Date(y!, m! - 1, d!, hh || 0, mm || 0).toISOString();
}

export function addDays(date: string, days: number): string {
    const [y, m, d] = date.split("-").map(Number);
    return localDate(new Date(y!, m! - 1, d! + days));
}

export const isDate = (s: unknown): s is string =>
    typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
