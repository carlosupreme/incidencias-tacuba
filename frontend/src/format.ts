const dateTime = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
const dayOnly = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric" });
const dayShort = new Intl.DateTimeFormat("es-MX", { weekday: "short", day: "numeric", month: "short" });
const timeOnly = new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit" });

const pad = (n: number) => String(n).padStart(2, "0");

export const fmtDateTime = (iso: string) => dateTime.format(new Date(iso));
export const fmtTime = (iso: string) => timeOnly.format(new Date(iso));

/** Fecha local `YYYY-MM-DD` de hoy (o de un instante). */
export function localDate(d: Date = new Date()): string {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const parseDay = (date: string) => {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(y!, m! - 1, d!);
};

export const fmtDay = (date: string) => dayOnly.format(parseDay(date));

export function addDays(date: string, days: number): string {
    const d = parseDay(date);
    d.setDate(d.getDate() + days);
    return localDate(d);
}

const daysBetween = (from: string, to: string) => Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86_400_000);

/** "Hoy, 9:28", "Ayer, 20:19", "jue 12 nov, 5:13". */
export function fmtWhen(iso: string): string {
    const d = new Date(iso);
    const diff = daysBetween(localDate(d), localDate());
    if (diff === 0) return `Hoy, ${timeOnly.format(d)}`;
    if (diff === 1) return `Ayer, ${timeOnly.format(d)}`;
    return `${dayShort.format(d)}, ${timeOnly.format(d)}`;
}

/** Plazo de una tarea, dicho como lo diría una persona. */
export function fmtDue(dueDate: string | null): { text: string; late: boolean } {
    if (!dueDate) return { text: "Sin fecha límite", late: false };
    const diff = daysBetween(localDate(), dueDate);
    if (diff < -1) return { text: `Atrasada ${-diff} días`, late: true };
    if (diff === -1) return { text: "Atrasada desde ayer", late: true };
    if (diff === 0) return { text: "Vence hoy", late: false };
    if (diff === 1) return { text: "Vence mañana", late: false };
    return { text: `Vence el ${fmtDay(dueDate)}`, late: false };
}

/** ISO → valor para <input type="datetime-local">, en hora local. */
export function toLocalInput(iso: string): string {
    const d = new Date(iso);
    return `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const fromLocalInput = (value: string): string => new Date(value).toISOString();

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Para buscar sin importar acentos ni mayúsculas. */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// --- Periodos para comparar ---

const monthLong = new Intl.DateTimeFormat("es-MX", { month: "long" });
const monthShort = new Intl.DateTimeFormat("es-MX", { month: "short" });
const dayMonth = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });

/** "2026-11" → "noviembre" (o "nov"). */
export function monthName(key: string, short = false): string {
    const [y, m] = key.split("-").map(Number);
    return (short ? monthShort : monthLong).format(new Date(y!, m! - 1, 1)).replace(".", "");
}

export const fmtDayMonth = (date: string) => dayMonth.format(parseDay(date)).replace(".", "");

export const daysInRange = (from: string, to: string) => daysBetween(from, to) + 1;

/** Primer día del mes que está `offset` meses después (o antes) del de `date`. */
export function monthStart(date: string, offset = 0): string {
    const [y, m] = date.split("-").map(Number);
    return localDate(new Date(y!, m! - 1 + offset, 1));
}

/** Último día del mes de `date`. */
export function monthEnd(date: string): string {
    return addDays(monthStart(date, 1), -1);
}
