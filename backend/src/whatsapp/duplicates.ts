import { db } from "../db/database.ts";
import { getAreaSettings } from "../settings.ts";
import { folioLabel } from "../scope.ts";
import { similarity } from "../text.ts";

export interface DuplicateHint {
    reportId: number;
    status: string;
    chatName: string;
    senderName: string;
    firstAt: string;
    incidentId: number | null;
    folio: number | null;
    folioLabel: string | null;
    reason: "misma foto" | "texto parecido";
    score: number;
    preview: string;
}

const TEXT_THRESHOLD = 0.6;

interface Candidate {
    id: number;
    status: string;
    chat_name: string;
    sender_name: string;
    first_at: string;
    incident_id: number | null;
    folio: number | null;
    code: string | null;
    text: string | null;
    hashes: string | null;
}

/**
 * Posibles duplicados de un reporte: la misma incidencia mandada a varios grupos
 * de la misma área.
 *
 * Dos señales: el mismo archivo (un reenvío conserva la foto byte por byte) o
 * un texto muy parecido. Sólo señala; unir o no lo decide el admin.
 */
export function findDuplicates(report: { id: number; area_id: number; first_at: string }, text: string, hashes: string[]): DuplicateHint[] {
    const hours = getAreaSettings(report.area_id).duplicateHours;
    const at = Date.parse(report.first_at);
    const candidates = db.all<Candidate>(
        `SELECT r.id, r.status, c.name AS chat_name, r.sender_name, r.first_at, r.incident_id, i.folio, ar.code,
                (SELECT group_concat(m.text, char(10)) FROM messages m WHERE m.report_id = r.id AND m.text != '') AS text,
                (SELECT group_concat(m.media_sha256) FROM messages m WHERE m.report_id = r.id AND m.media_sha256 IS NOT NULL) AS hashes
         FROM reports r JOIN chats c ON c.id = r.chat_id JOIN areas ar ON ar.id = r.area_id LEFT JOIN incidents i ON i.id = r.incident_id
         WHERE r.area_id = ? AND r.id != ? AND r.status != 'rejected' AND r.first_at BETWEEN ? AND ?`,
        report.area_id,
        report.id,
        new Date(at - hours * 3_600_000).toISOString(),
        new Date(at + hours * 3_600_000).toISOString(),
    );

    const own = new Set(hashes);
    const hints: DuplicateHint[] = [];
    for (const candidate of candidates) {
        const sameMedia = own.size > 0 && (candidate.hashes ?? "").split(",").some((hash) => own.has(hash));
        const score = sameMedia ? 1 : similarity(text, candidate.text ?? "");
        if (!sameMedia && score < TEXT_THRESHOLD) continue;
        hints.push({
            reportId: candidate.id,
            status: candidate.status,
            chatName: candidate.chat_name,
            senderName: candidate.sender_name,
            firstAt: candidate.first_at,
            incidentId: candidate.incident_id,
            folio: candidate.folio,
            folioLabel: candidate.folio !== null && candidate.code ? folioLabel(candidate.code, candidate.folio) : null,
            reason: sameMedia ? "misma foto" : "texto parecido",
            score: Math.round(score * 100) / 100,
            preview: (candidate.text ?? "").slice(0, 160),
        });
    }
    // Primero los que ya son incidencia: unir a un folio existente es lo más útil.
    return hints.sort((a, b) => Number(b.incidentId !== null) - Number(a.incidentId !== null) || b.score - a.score).slice(0, 5);
}
