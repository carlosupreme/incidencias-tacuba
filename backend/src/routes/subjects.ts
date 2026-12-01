import { Router } from "express";
import { z } from "zod";
import { db } from "../db/database.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import { requireArea, requireAreaAdmin } from "../scope.ts";
import { emitToAll } from "../sse.ts";
import { cleanSubjectName, subjectKey } from "../subjects.ts";
import { idParam } from "./helpers.ts";

/** Personas atendidas del área: sugerencias al registrar una tarea y su administración. */
export const subjectsRouter = Router();
subjectsRouter.use(requireArea);

interface SubjectRow {
    id: number;
    name: string;
    active: number;
    uses: number;
    last_used: string | null;
}

/**
 * Las que se sugieren, las más usadas primero. El administrador también ve las
 * ocultas, para poder volver a mostrarlas.
 */
subjectsRouter.get("/", (req, res) => {
    const scope = req.scope!;
    const all = scope.isAdmin && req.query.all === "1";
    const rows = db.all<SubjectRow>(
        `SELECT s.id, s.name, s.active, COUNT(ts.task_id) AS uses, MAX(t.done_date) AS last_used
         FROM action_subjects s
         LEFT JOIN task_subjects ts ON ts.subject_id = s.id
         LEFT JOIN tasks t ON t.id = ts.task_id
         WHERE s.area_id = ? AND s.merged_into IS NULL ${all ? "" : "AND s.active = 1"}
         GROUP BY s.id ORDER BY uses DESC, s.name`,
        scope.areaId,
    );
    res.json(rows.map((row) => ({ id: row.id, name: row.name, active: Boolean(row.active), uses: row.uses, lastUsed: row.last_used })));
});

function loadSubject(areaId: number, id: number) {
    const row = db.get<{ id: number; name: string }>("SELECT id, name FROM action_subjects WHERE id = ? AND area_id = ? AND merged_into IS NULL", id, areaId);
    if (!row) throw notFound("Persona");
    return row;
}

/** Corregir cómo se escribe, u ocultarla si no es una persona (por ejemplo, "Cliente"). */
subjectsRouter.patch("/:id", requireAreaAdmin, (req, res) => {
    const scope = req.scope!;
    const input = z.object({ name: z.string().trim().min(1).max(60).optional(), active: z.boolean().optional() }).parse(req.body);
    const subject = loadSubject(scope.areaId, idParam(req));
    if (input.name !== undefined) {
        const name = cleanSubjectName(input.name);
        const key = subjectKey(name);
        if (!key) throw badRequest("Escribe un nombre");
        const other = db.get<{ id: number }>("SELECT id FROM action_subjects WHERE area_id = ? AND name_key = ? AND id != ?", scope.areaId, key, subject.id);
        if (other) throw new HttpError(409, `Ya existe "${name}". Para juntarlas usa Unir.`);
        db.run("UPDATE action_subjects SET name = ?, name_key = ? WHERE id = ?", name, key, subject.id);
    }
    if (input.active !== undefined) db.run("UPDATE action_subjects SET active = ? WHERE id = ?", input.active ? 1 : 0, subject.id);
    emitToAll("catalogs");
    res.json({ ok: true });
});

/**
 * Unir dos formas de escribir a la misma persona ("Geovani" en "Geovanni"):
 * sus tareas pasan a la que queda, y quien vuelva a escribir la otra forma cae en ella.
 */
subjectsRouter.post("/:id/merge", requireAreaAdmin, (req, res) => {
    const scope = req.scope!;
    const { intoId } = z.object({ intoId: z.number().int().positive() }).parse(req.body);
    const from = loadSubject(scope.areaId, idParam(req));
    const into = loadSubject(scope.areaId, intoId);
    if (from.id === into.id) throw badRequest("Elige otra persona");
    db.tx(() => {
        db.run("INSERT OR IGNORE INTO task_subjects (task_id, subject_id) SELECT task_id, ? FROM task_subjects WHERE subject_id = ?", into.id, from.id);
        db.run("DELETE FROM task_subjects WHERE subject_id = ?", from.id);
        db.run("UPDATE action_subjects SET merged_into = ? WHERE merged_into = ?", into.id, from.id);
        db.run("UPDATE action_subjects SET merged_into = ?, active = 0 WHERE id = ?", into.id, from.id);
        db.run("UPDATE action_subjects SET active = 1 WHERE id = ?", into.id);
    });
    emitToAll("catalogs");
    res.json({ ok: true });
});
