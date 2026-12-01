import { Router } from "express";
import { z } from "zod";
import { destroyUserSessions, hashPassword, requireSuperAdmin } from "../auth.ts";
import { db } from "../db/database.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import { emitToAll } from "../sse.ts";
import { nowIso } from "../time.ts";
import { idParam } from "./helpers.ts";

export const usersRouter = Router();
usersRouter.use(requireSuperAdmin);

interface UserRow {
    id: number;
    name: string;
    username: string;
    role: "admin" | "supervisor";
    title: string;
    active: number;
    is_super_admin: number;
    pendingTasks: number;
}

const USER_SELECT = `
    SELECT u.id, u.name, u.username, u.role, u.title, u.active, u.is_super_admin,
           (SELECT COUNT(*) FROM tasks t JOIN incidents i ON i.id = t.incident_id
             WHERE t.assignee_id = u.id AND t.status != 'realizada' AND i.status != 'cancelada') AS pendingTasks
    FROM users u`;

function serialize(row: UserRow) {
    const { is_super_admin, active, ...rest } = row;
    return {
        ...rest,
        active: Boolean(active),
        isSuperAdmin: Boolean(is_super_admin),
        areas: db.all<{ id: number; name: string; code: string }>(
            "SELECT a.id, a.name, a.code FROM user_areas ua JOIN areas a ON a.id = ua.area_id WHERE ua.user_id = ? ORDER BY a.name",
            row.id,
        ),
    };
}

const fields = {
    name: z.string().trim().min(1, "Escribe el nombre").max(120),
    username: z.string().trim().min(3, "El usuario debe tener al menos 3 caracteres").max(40).regex(/^[A-Za-z0-9._-]+$/, "El usuario sólo puede llevar letras, números, punto y guiones"),
    role: z.enum(["admin", "supervisor"]),
    title: z.string().trim().max(120),
    password: z.string().min(6, "La contraseña debe tener al menos 6 caracteres").max(200),
    isSuperAdmin: z.boolean(),
    areaIds: z.array(z.number().int().positive()).min(1, "Asigna al menos un área").max(100),
};

const usernameTaken = (username: string, exceptId = 0) =>
    Boolean(db.get("SELECT 1 FROM users WHERE username = ? AND id != ?", username, exceptId));

function assertAreasExist(ids: number[]) {
    for (const id of new Set(ids)) if (!db.get("SELECT 1 FROM areas WHERE id = ?", id)) throw badRequest("Una de las áreas no existe");
}

function setAreas(userId: number, ids: number[]) {
    db.run("DELETE FROM user_areas WHERE user_id = ?", userId);
    for (const id of new Set(ids)) db.run("INSERT INTO user_areas (user_id, area_id) VALUES (?, ?)", userId, id);
}

usersRouter.get("/", (_req, res) => {
    res.json(db.all<UserRow>(`${USER_SELECT} ORDER BY u.active DESC, u.role, u.name`).map(serialize));
});

usersRouter.post("/", (req, res) => {
    const input = z.object({ ...fields, title: fields.title.default(""), isSuperAdmin: fields.isSuperAdmin.default(false) }).parse(req.body);
    if (usernameTaken(input.username)) throw new HttpError(409, "Ya existe alguien con ese usuario");
    if (input.isSuperAdmin && input.role !== "admin") throw badRequest("Sólo un administrador puede ser súper admin");
    assertAreasExist(input.areaIds);
    const id = db.tx(() => {
        const created = db.run(
            "INSERT INTO users (name, username, password_hash, role, title, is_super_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            input.name, input.username, hashPassword(input.password), input.role, input.title, input.isSuperAdmin, nowIso(),
        ).id;
        setAreas(created, input.areaIds);
        return created;
    });
    emitToAll("catalogs");
    res.status(201).json(serialize(db.get<UserRow>(`${USER_SELECT} WHERE u.id = ?`, id)!));
});

/** La app no puede quedarse sin nadie que administre usuarios, áreas y WhatsApp. */
function assertNotLastSuperAdmin(userId: number) {
    const others = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM users WHERE is_super_admin = 1 AND active = 1 AND id != ?", userId)!.total;
    if (others === 0) throw badRequest("Debe quedar al menos un súper administrador activo");
}

usersRouter.patch("/:id", (req, res) => {
    const id = idParam(req);
    const input = z.object({ ...fields, active: z.boolean() }).partial().parse(req.body);
    const current = db.get<{ role: string; active: number; is_super_admin: number }>("SELECT role, active, is_super_admin FROM users WHERE id = ?", id);
    if (!current) throw notFound("Usuario");

    const role = input.role ?? current.role;
    // Dejar de ser admin implica dejar de ser súper admin.
    const isSuper = role === "admin" ? input.isSuperAdmin ?? Boolean(current.is_super_admin) : false;
    if (input.isSuperAdmin && role !== "admin") throw badRequest("Sólo un administrador puede ser súper admin");

    const losesSuper = Boolean(current.is_super_admin) && Boolean(current.active) && (!isSuper || input.active === false);
    if (losesSuper) {
        if (id === req.user!.id) throw badRequest("No puedes quitarte a ti mismo el acceso de súper administrador");
        assertNotLastSuperAdmin(id);
    }
    if (input.username && usernameTaken(input.username, id)) throw new HttpError(409, "Ya existe alguien con ese usuario");

    if (input.areaIds) {
        assertAreasExist(input.areaIds);
        const keep = new Set(input.areaIds);
        const blocked = db.all<{ name: string; total: number; area_id: number }>(
            `SELECT a.name, t.area_id, COUNT(*) AS total FROM tasks t JOIN areas a ON a.id = t.area_id JOIN incidents i ON i.id = t.incident_id
             WHERE t.assignee_id = ? AND t.status != 'realizada' AND i.status != 'cancelada' GROUP BY t.area_id`,
            id,
        ).filter((row) => !keep.has(row.area_id));
        if (blocked.length > 0) {
            const detail = blocked.map((row) => `${row.total} en ${row.name}`).join(", ");
            throw new HttpError(409, `Tiene tareas pendientes (${detail}). Reasígnalas antes de quitarle el área.`);
        }
    }

    db.tx(() => {
        if (input.name !== undefined) db.run("UPDATE users SET name = ? WHERE id = ?", input.name, id);
        if (input.username !== undefined) db.run("UPDATE users SET username = ? WHERE id = ?", input.username, id);
        if (input.role !== undefined) db.run("UPDATE users SET role = ? WHERE id = ?", input.role, id);
        if (input.title !== undefined) db.run("UPDATE users SET title = ? WHERE id = ?", input.title, id);
        if (input.active !== undefined) db.run("UPDATE users SET active = ? WHERE id = ?", input.active, id);
        if (input.password !== undefined) db.run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(input.password), id);
        db.run("UPDATE users SET is_super_admin = ? WHERE id = ?", isSuper, id);
        if (input.areaIds) setAreas(id, input.areaIds);
    });
    // Cambiar la contraseña o desactivar a alguien cierra sus sesiones abiertas.
    if (input.password !== undefined || input.active === false) destroyUserSessions(id);
    emitToAll("catalogs");
    emitToAll("areas");
    res.json(serialize(db.get<UserRow>(`${USER_SELECT} WHERE u.id = ?`, id)!));
});

usersRouter.delete("/:id", (req, res) => {
    const id = idParam(req);
    const current = db.get<{ is_super_admin: number }>("SELECT is_super_admin FROM users WHERE id = ?", id);
    if (!current) throw notFound("Usuario");
    if (id === req.user!.id) throw badRequest("No puedes eliminar tu propio usuario");
    if (current.is_super_admin) assertNotLastSuperAdmin(id);
    const tasks = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM tasks WHERE assignee_id = ?", id)!.total;
    const requests = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM task_requests WHERE requested_by = ?", id)!.total;
    if (tasks + requests > 0) {
        throw new HttpError(409, `Tiene ${tasks} ${tasks === 1 ? "tarea" : "tareas"} en la bitácora. Quítale el acceso; su historial se conserva.`);
    }
    db.run("DELETE FROM users WHERE id = ?", id);
    emitToAll("catalogs");
    res.json({ ok: true });
});
