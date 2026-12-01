/**
 * Normalización de texto.
 *
 * En los grupos hay quien escribe con "letras bonitas" (𝗣𝗮𝗾𝘂𝗲𝘁𝗲, ᴇɴᴛʀᴇɢᴀ).
 * Se ven como letras pero son otros caracteres Unicode: no se pueden buscar,
 * ni comparar, ni ordenar. Aquí se devuelven a letras normales.
 */

const SMALL_CAPS: Record<string, string> = {
    "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ꜰ": "f", "ɢ": "g", "ʜ": "h", "ɪ": "i",
    "ᴊ": "j", "ᴋ": "k", "ʟ": "l", "ᴍ": "m", "ɴ": "n", "ᴏ": "o", "ᴘ": "p", "ǫ": "q", "ʀ": "r",
    "ꜱ": "s", "ᴛ": "t", "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z",
};
const SMALL_CAPS_RE = new RegExp(`[${Object.keys(SMALL_CAPS).join("")}]`, "g");

/** Texto legible: mismas palabras, con letras normales. Conserva acentos y mayúsculas. */
export function readable(text: string): string {
    return text.normalize("NFKC").replace(SMALL_CAPS_RE, (c) => SMALL_CAPS[c] ?? c);
}

/** Forma de comparación: minúsculas, sin acentos, sin letras decorativas. */
export function plain(text: string): string {
    return readable(text)
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase();
}

const STOPWORDS = new Set(
    "que los las del con por para una uno unos unas esta este esto estan está como pero muy mas más sus son fue hay nos les sin sobre entre cuando tambien también favor buenas buenos dias días tardes noches gracias".split(" ").map(plain),
);

export function tokens(text: string): Set<string> {
    return new Set(
        plain(text)
            .split(/[^a-z0-9ñ]+/)
            .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
    );
}

/** Parecido entre dos textos (coeficiente de Dice sobre palabras), de 0 a 1. */
export function similarity(a: string, b: string): number {
    const ta = tokens(a);
    const tb = tokens(b);
    if (Math.min(ta.size, tb.size) < 2) return 0;
    let shared = 0;
    for (const w of ta) if (tb.has(w)) shared++;
    return (2 * shared) / (ta.size + tb.size);
}

/** Nombre de WhatsApp sin emojis ni adornos: "Laura Aguilera ✿(*‿*)" → "Laura Aguilera". */
export function cleanName(name: string): string {
    return readable(name)
        .replace(/[^\p{L}\p{N}.\s-]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}
