import { comparedCounts, isoRange, overdueNow, periodSummary, type Dimension } from "../../analytics.ts";
import { db } from "../../db/database.ts";
import type { AreaScope } from "../../scope.ts";
import { pendingRequestCount } from "../../taskRequests.ts";
import { plain, similarity, tokens } from "../../text.ts";
import { localDate } from "../../time.ts";
import type { AiProvider } from "../ports.ts";
import { previousPeriod, rangeLabel } from "./visuals.ts";

/**
 * La siguiente pregunta que se ofrece al terminar de responder.
 *
 * Para que sea inteligente y no genérica, el modelo la elige viendo tres cosas:
 * lo que se acaba de mostrar, lo que ya se preguntó y los hechos de la operación
 * que hoy merecen atención. Lo que propone se valida antes de mostrarse.
 */
export interface FollowUp {
    hook: string;
    question: string;
    query: string;
}

const TIMEOUT_MS = 12_000;
const MAX_SEEN = 4;
const MAX_SEEN_CHARS = 1800;

const DIMENSION_NAMES: [Dimension, string][] = [["cliente", "Cliente"], ["categoria", "Categoría"], ["departamento", "Departamento"]];

/** Hechos reales del mes contra los mismos días del mes pasado, dentro del alcance. */
export function buildSignals(scope: AreaScope, today = localDate()): string[] {
    const from = `${today.slice(0, 7)}-01`;
    const previous = previousPeriod(from, today);
    const range = isoRange(from, today);
    const before = isoRange(previous.from, previous.to);
    const nowLabel = rangeLabel(from, today);
    const beforeLabel = rangeLabel(previous.from, previous.to);
    const signals: string[] = [];

    const current = periodSummary(scope, range, today);
    const past = periodSummary(scope, before, today);
    signals.push(`Incidencias: ${current.incidents.total} en ${nowLabel}, ${past.incidents.total} en ${beforeLabel}.`);

    for (const [dimension, label] of DIMENSION_NAMES) {
        const rows = comparedCounts(scope, dimension, range, before).filter((row) => row.name !== "Sin categoría");
        const sorted = [...rows].sort((a, b) => b.total - b.previous - (a.total - a.previous));
        const rise = sorted[0];
        const fall = sorted.at(-1);
        if (rise && rise.total - rise.previous >= 2) signals.push(`${label} que más subió: ${rise.name}, de ${rise.previous} a ${rise.total}.`);
        if (fall && fall.previous - fall.total >= 2) signals.push(`${label} que más bajó: ${fall.name}, de ${fall.previous} a ${fall.total}.`);
    }

    const overdue = overdueNow(scope, today);
    const totalOverdue = overdue.reduce((sum, row) => sum + row.total, 0);
    if (totalOverdue > 0) {
        signals.push(scope.isAdmin
            ? `Tareas atrasadas hoy: ${totalOverdue}. Por responsable: ${overdue.slice(0, 4).map((row) => `${row.name} ${row.total}`).join(", ")}.`
            : `Tienes ${totalOverdue} tareas atrasadas hoy.`);
    }

    const high = db.get<{ total: number }>(`SELECT COUNT(*) AS total FROM incidents i WHERE ${scope.incidents("i")} AND i.status = 'abierta' AND i.priority = 'alta'`)!.total;
    if (high > 0) signals.push(`Incidencias abiertas de prioridad alta: ${high}.`);
    if (current.incidents.withoutTasks! > 0 && scope.isAdmin) signals.push(`Incidencias de ${nowLabel} sin tareas asignadas: ${current.incidents.withoutTasks}.`);
    if (scope.isAdmin) {
        const requests = pendingRequestCount(scope);
        if (requests > 0) signals.push(`Apelaciones o correcciones por resolver: ${requests}.`);
    }
    return signals;
}

/** "Sí", "va", "dale, por favor"… pero no una pregunta nueva que empiece igual. */
const ACCEPTANCE = /^(s[ií]|sip|simon|claro|dale|va|vale|ok|okay|adelante|por favor|porfa|me gustar[ií]a|hazlo|mu[eé]stramela|mu[eé]stramelo|ensename|ens[eé][ñn]amela|perfecto|de acuerdo|[oó]rale|obvio)$/;

export function isAcceptance(message: string): boolean {
    const text = message.trim();
    if (text.includes("?") || text.includes("¿")) return false;
    const parts = plain(text).replace(/[.!]+/g, "").split(/[,\s]+/).filter(Boolean);
    if (parts.length === 0 || parts.length > 5) return false;
    // Admite frases cortas como "sí por favor" o "va dale".
    return ACCEPTANCE.test(parts.join(" ")) || parts.every((word, index) => ACCEPTANCE.test(word) || (index > 0 && ["por", "favor", "gracias", "me", "gustaria"].includes(word)));
}

export const acceptedSuggestion = (message: string, pending: FollowUp | null): string | null => (pending && isAcceptance(message) ? pending.query : null);

const GENERIC = new Set(["incidencias", "incidencia", "tareas", "tarea", "atrasadas", "pendientes", "clientes", "cliente", "este", "mes", "hoy", "ver", "gustaria", "subio", "bajo"]);
const numbersIn = (text: string) => text.match(/\d+(?:[.,]\d+)?/g) ?? [];
const ACTIONS = /^\s*(reasigna|asigna|crea|edita|aprueba|rechaza|env[ií]a|manda|exporta|elimina|borra|cancela|avisa|notifica)\b/i;

/** Mismas palabras con otro ángulo ("por categoría" y "por departamento") es otra pregunta. */
const ANGLES = /categor|departament|client|responsab|grupo|prioridad|accion|tendencia|semana|antig|viej|report/g;
const anglesOf = (text: string) => [...new Set(plain(text).match(ANGLES) ?? [])].sort().join();

function isSameQuestion(previous: string, query: string): boolean {
    if (plain(previous).trim() === plain(query).trim()) return true;
    return similarity(previous, query) >= 0.75 && anglesOf(previous) === anglesOf(query);
}

/** Clientes, categorías o departamentos que las señales destacan. */
const signalNames = (signals: string[]) => signals.flatMap((signal) => signal.match(/(?:subió|bajó): (.+?), de \d/)?.[1] ?? []);

type Checked = { followUp: FollowUp } | { skip: true } | { rejected: string };

/** Lo que propone el modelo se valida antes de mostrarse a nadie. */
function check(
    raw: { shouldSuggest: boolean; hook: string; question: string; query: string },
    answer: string,
    context: string,
    asked: string[],
    role: "admin" | "supervisor",
    focus: { names: string[]; shown: string } | null,
): Checked {
    if (!raw.shouldSuggest) return { skip: true };
    const clean = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);
    let hook = clean(raw.hook, 140);
    let question = clean(raw.question, 130);
    const query = clean(raw.query, 240);
    if (question.length < 12 || query.length < 8) return { rejected: "La pregunta quedó incompleta." };
    if (!question.startsWith("¿")) question = `¿${question}`;
    if (!question.endsWith("?")) question = `${question.replace(/[.!]+$/, "")}?`;
    const all = `${hook} ${question} ${query}`;
    if (/https?:|www\./i.test(all)) return { rejected: "No uses enlaces." };
    if (/sin categor/i.test(plain(all))) return { rejected: "No sugieras nada sobre \"Sin categoría\"." };
    if (/\b(mis|mi)\b/i.test(question)) return { rejected: "La pregunta se le dice a la persona: usa \"tus\", no \"mis\"." };
    if (role === "admin" && /\b(tus|tu)\b/i.test(question)) return { rejected: "Es administrador: esos datos no son \"suyos\". Nombra a la persona o al equipo, sin \"tus\"." };
    // El asistente sólo consulta: no puede ofrecer lo que no sabe hacer.
    if (ACTIONS.test(query)) return { rejected: "El asistente sólo consulta; no propongas acciones." };
    // Una cifra que no salió de los datos no se le muestra a nadie.
    const known = new Set(numbersIn(context));
    if (numbersIn(hook).some((number) => !known.has(number))) return { rejected: "Usaste una cifra que no aparece en los datos." };
    if (asked.some((previous) => isSameQuestion(previous, query))) return { rejected: "Eso ya se preguntó." };
    // Si la respuesta trajo datos, se profundiza en ellos; no se salta a otro tema por una señal.
    const offTopic = focus?.names.find((name) => plain(`${question} ${query}`).includes(plain(name)) && !plain(focus.shown).includes(plain(name)));
    if (offTopic) return { rejected: `${offTopic} no aparece en lo que se acaba de mostrar; propón algo sobre lo que sí se mostró.` };
    // Repetir lo que la respuesta acaba de decir no aporta: el gancho debe traer un dato nuevo.
    const said = new Set(numbersIn(answer));
    if (!numbersIn(hook).some((number) => !said.has(number))) hook = "";
    // Y debe hablar de lo mismo que se ofrece: un dato suelto confunde más de lo que ayuda.
    const offer = tokens(`${question} ${query}`);
    if (![...tokens(hook)].some((word) => offer.has(word) && !GENERIC.has(word))) hook = "";
    return { followUp: { hook, question, query } };
}

export async function createFollowUp(
    provider: AiProvider,
    scope: AreaScope,
    turn: { question: string; answer: string; seen: string[]; recentQuestions: string[] },
    signal?: AbortSignal,
): Promise<FollowUp | null> {
    try {
        const signals = buildSignals(scope);
        const seen = turn.seen.slice(-MAX_SEEN).map((content) => content.replace(/,?"nota_para_responder":"[^"]*"/, "").slice(0, MAX_SEEN_CHARS));
        const timeout = AbortSignal.timeout(TIMEOUT_MS);
        const limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const context = [turn.answer, ...seen, ...signals].join(" ");
        const hasData = seen.length > 0 && !seen.every((content) => content.includes('"sin_datos"'));
        const focus = hasData ? { names: signalNames(signals), shown: [turn.question, turn.answer, ...seen].join(" ") } : null;
        let rejected: string | undefined;
        // Un segundo intento, diciéndole qué estuvo mal. Si tampoco sirve, mejor no sugerir nada.
        for (let attempt = 0; attempt < 2; attempt++) {
            const raw = await provider.followUps.suggestFollowUp(
                {
                    userName: scope.user.name,
                    role: scope.user.role,
                    scopeLabel: scope.current?.name ?? "todas las áreas",
                    today: localDate(),
                    question: turn.question,
                    answer: turn.answer,
                    seen,
                    recentQuestions: turn.recentQuestions.slice(-12),
                    signals,
                    ...(rejected ? { rejected } : {}),
                },
                limit,
            );
            const result = check(raw, turn.answer, context, turn.recentQuestions, scope.user.role, focus);
            if ("followUp" in result) return result.followUp;
            if ("skip" in result) {
                console.info(`[asistente] sin sugerencia: el modelo no vio qué ofrecer ("${turn.question.slice(0, 60)}")`);
                return null;
            }
            rejected = result.rejected;
            console.info(`[asistente] sugerencia descartada: ${rejected} ("${raw.question.slice(0, 70)}")`);
        }
        return null;
    } catch (error) {
        if (!signal?.aborted) console.warn("[asistente] sin sugerencia:", (error as Error).message);
        return null;
    }
}
