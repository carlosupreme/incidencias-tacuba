import { cleanName, plain, readable } from "../text.ts";

/**
 * Sugerencias para el formulario de aprobación. Son sólo un punto de partida:
 * el admin siempre puede corregirlas antes de aprobar.
 */

const SIGNATURE = /(?:^|[\s,.;])(?:att?e?|atentamente)[.:,]?\s+((?:(?:sra|sr|lic|cp|ing)\.?\s+)?\p{L}+(?:\s\p{Lu}\p{L}+)?)\s*[.!]*\s*$/iu;

/**
 * Quién reportó. Los teléfonos se comparten y se usa el número de la lavandería,
 * así que la firma dentro del mensaje ("Atte Paulina") pesa más que el nombre del
 * WhatsApp.
 */
export function suggestReporter(texts: string[], senderName: string): string {
    for (const text of texts) {
        const match = readable(text).match(SIGNATURE);
        if (match?.[1]) return match[1].trim();
    }
    const name = cleanName(senderName);
    return name && !/^\+?[\d\s-]+$/.test(name) ? name : "N/A";
}

/** Descripción propuesta: los textos del reporte, en orden, con letras normales. */
export function suggestDescription(texts: string[]): string {
    return texts
        .map((text) => readable(text).trim())
        .filter(Boolean)
        .join("\n");
}

const GENERIC_PREFIX = /^(hotel|casa|villas?|salon)\s+/;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Clientes mencionados en el texto. Los reportes dicen "paquete de abu" o
 * "toalla de principal", no "Hotel ABU": se busca el nombre con y sin el prefijo.
 */
export function suggestClients(text: string, clients: { id: number; name: string }[]): number[] {
    const haystack = ` ${plain(text).replace(/[^a-z0-9ñ]+/g, " ")} `;
    // El catálogo puede traer el mismo cliente dos veces ("ABU" y "Hotel ABU"):
    // se propone uno solo por nombre corto, el de nombre más completo.
    const found = new Map<string, { id: number; length: number }>();
    for (const client of clients) {
        const full = plain(client.name).replace(/[^a-z0-9ñ]+/g, " ").trim();
        const short = full.replace(GENERIC_PREFIX, "");
        const candidates = short.length >= 3 && short !== full ? [full, short] : [full];
        if (!candidates.some((name) => name.length >= 3 && new RegExp(`\\s${escapeRegExp(name)}\\s`).test(haystack))) continue;
        const previous = found.get(short);
        if (!previous || full.length > previous.length) found.set(short, { id: client.id, length: full.length });
    }
    return [...found.values()].map((match) => match.id).sort((a, b) => a - b);
}
