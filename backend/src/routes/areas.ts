import { Router } from "express";
import { z } from "zod";
import { requireSuperAdmin } from "../auth.ts";
import { db } from "../db/database.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import { emitToAll } from "../sse.ts";
import { nowIso } from "../time.ts";
import { idParam } from "./helpers.ts";

export const areasRouter = Router();
areasRouter.use(requireSuperAdmin);

const nameField = z.string().trim().min(2, "Escribe el nombre del área").max(60);
const codeField = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,6}$/, "El prefijo lleva de 2 a 6 letras o números, como LAV");

const AREA_SELECT = `
    SELECT a.id, a.name, a.code, a.active,
           (SELECT COUNT(*) FROM incidents i WHERE i.area_id = a.id) AS incidents,
           (SELECT COUNT(*) FROM chats c WHERE c.area_id = a.id) AS groups,
           (SELECT COUNT(*) FROM user_areas ua JOIN users u ON u.id = ua.user_id WHERE ua.area_id = a.id AND u.active = 1) AS users,
           (SELECT COUNT(*) FROM categories x WHERE x.area_id = a.id) AS categories,
           (SELECT COUNT(*) FROM action_types x WHERE x.area_id = a.id) AS actionTypes,
           (SELECT COUNT(*) FROM departments x WHERE x.area_id = a.id) AS departments
    FROM areas a`;

const serialize = (row: Record<string, unknown>) => ({ ...row, active: Boolean(row.active) });

areasRouter.get("/", (_req, res) => {
    res.json(db.all(`${AREA_SELECT} ORDER BY a.active DESC, a.name`).map(serialize));
});

/** Un área nueva puede arrancar con el catálogo de otra, para no capturarlo desde cero. */
areasRouter.post("/", (req, res) => {
    const input = z.object({ name: nameField, code: codeField, copyFromAreaId: z.number().int().positive().nullable().default(null) }).parse(req.body);
    if (db.get("SELECT 1 FROM areas WHERE name = ?", input.name)) throw new HttpError(409, "Ya existe un área con ese nombre");
    if (db.get("SELECT 1 FROM areas WHERE code = ?", input.code)) throw new HttpError(409, "Ese prefijo de folio ya lo usa otra área");
    if (input.copyFromAreaId && !db.get("SELECT 1 FROM areas WHERE id = ?", input.copyFromAreaId)) throw badRequest("El área a copiar no existe");

    const id = db.tx(() => {
        const now = nowIso();
        const created = db.run("INSERT INTO areas (name, code, created_at) VALUES (?, ?, ?)", input.name, input.code, now).id;
        // Quien la crea entra a ella; a los demás se les asigna de forma explícita.
        db.run("INSERT INTO user_areas (user_id, area_id) VALUES (?, ?)", req.user!.id, created);
        if (input.copyFromAreaId) {
            for (const table of ["departments", "categories", "action_types"]) {
                db.run(`INSERT INTO ${table} (area_id, name, active, created_at) SELECT ?, name, active, ? FROM ${table} WHERE area_id = ?`, created, now, input.copyFromAreaId);
            }
            db.run("INSERT INTO area_settings (area_id, key, value) SELECT ?, key, value FROM area_settings WHERE area_id = ?", created, input.copyFromAreaId);
        }
        return created;
    });
    emitToAll("areas");
    emitToAll("catalogs");
    res.status(201).json(serialize(db.get(`${AREA_SELECT} WHERE a.id = ?`, id)!));
});

areasRouter.patch("/:id", (req, res) => {
    const id = idParam(req);
    const input = z.object({ name: nameField, code: codeField, active: z.boolean() }).partial().parse(req.body);
    const current = db.get<{ code: string; active: number }>("SELECT code, active FROM areas WHERE id = ?", id);
    if (!current) throw notFound("Área");

    if (input.name && db.get("SELECT 1 FROM areas WHERE name = ? AND id != ?", input.name, id)) throw new HttpError(409, "Ya existe un área con ese nombre");
    if (input.code && input.code !== current.code.toUpperCase()) {
        if (db.get("SELECT 1 FROM areas WHERE code = ? AND id != ?", input.code, id)) throw new HttpError(409, "Ese prefijo de folio ya lo usa otra área");
        // Los folios ya emitidos no cambian de nombre.
        if (db.get("SELECT 1 FROM incidents WHERE area_id = ? LIMIT 1", id)) throw badRequest("Esta área ya tiene folios emitidos; su prefijo no se puede cambiar");
    }
    if (input.active === false && current.active) {
        const stranded = db.all<{ name: string }>(
            `SELECT u.name FROM users u JOIN user_areas ua ON ua.user_id = u.id
             WHERE ua.area_id = ? AND u.active = 1
               AND NOT EXISTS (SELECT 1 FROM user_areas o JOIN areas a ON a.id = o.area_id WHERE o.user_id = u.id AND a.active = 1 AND a.id != ?)`,
            id,
            id,
        );
        if (stranded.length > 0) throw new HttpError(409, `Primero asigna otra área a: ${stranded.map((user) => user.name).join(", ")}`);
    }

    if (input.name !== undefined) db.run("UPDATE areas SET name = ? WHERE id = ?", input.name, id);
    if (input.code !== undefined) db.run("UPDATE areas SET code = ? WHERE id = ?", input.code, id);
    if (input.active !== undefined) db.run("UPDATE areas SET active = ? WHERE id = ?", input.active, id);
    emitToAll("areas");
    emitToAll("catalogs");
    res.json(serialize(db.get(`${AREA_SELECT} WHERE a.id = ?`, id)!));
});
