import { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import { getAiProvider } from "../ai/infra/index.ts";
import { requireSuperAdmin } from "../auth.ts";
import { config } from "../config.ts";
import { db } from "../db/database.ts";
import { HttpError, badRequest, notFound } from "../errors.ts";
import { type AreaScope, requireArea, requireAreaAdmin } from "../scope.ts";
import { getAreaSettings, updateAreaSettings } from "../settings.ts";
import { emitToAll } from "../sse.ts";
import { nowIso } from "../time.ts";
import { idParam } from "./helpers.ts";

export const catalogsRouter = Router();

/** Los clientes son de toda la app; el resto de los catálogos es de cada área. */
const AREA_KINDS = {
    departments: { table: "departments", label: "departamento", uses: [{ table: "incident_departments", column: "department_id", link: true }] },
    categories: { table: "categories", label: "categoría", uses: [{ table: "incidents", column: "category_id", link: false }] },
    "action-types": { table: "action_types", label: "tipo de acción", uses: [{ table: "tasks", column: "action_type_id", link: false }] },
} as const;

const CLIENTS = { table: "clients", label: "cliente", uses: [{ table: "incident_clients", column: "client_id", link: true }] } as const;

type AreaKind = keyof typeof AREA_KINDS;

const areaKind = (value: unknown) => {
    if (typeof value !== "string" || !(value in AREA_KINDS)) throw notFound("Catálogo");
    return AREA_KINDS[value as AreaKind];
};

const flag = <T extends { active?: unknown; monitored?: unknown }>(row: T) => ({
    ...row,
    ...(row.active !== undefined ? { active: Boolean(row.active) } : {}),
    ...(row.monitored !== undefined ? { monitored: Boolean(row.monitored) } : {}),
});

/** Con varias áreas a la vez, un mismo nombre se distingue por su prefijo. */
const areaLabel = (scope: AreaScope, alias: string) => (scope.isAll ? `${alias}.name || ' (' || ar.code || ')'` : `${alias}.name`);

export function readCatalogs(scope: AreaScope) {
    const fromArea = (table: string) =>
        db.all<{ id: number; name: string; active: number }>(
            `SELECT x.id, ${areaLabel(scope, "x")} AS name, x.active FROM ${table} x JOIN areas ar ON ar.id = x.area_id WHERE ${scope.on("x")} ORDER BY x.name`,
        ).map(flag);
    return {
        clients: db.all("SELECT id, name, active FROM clients ORDER BY name").map(flag),
        departments: fromArea("departments"),
        categories: fromArea("categories"),
        actionTypes: fromArea("action_types"),
        chats: db.all<{ id: number; name: string; jid: string | null; monitored: number }>(
            `SELECT x.id, ${areaLabel(scope, "x")} AS name, x.jid, x.monitored FROM chats x JOIN areas ar ON ar.id = x.area_id
             WHERE ${scope.on("x")} ORDER BY x.monitored DESC, x.name`,
        ).map(flag),
        // Quién puede recibir tareas en este alcance. No incluye usuario ni datos de acceso.
        assignees: db.all(
            `SELECT DISTINCT u.id, u.name, u.title, u.role FROM users u JOIN user_areas ua ON ua.user_id = u.id
             WHERE u.active = 1 AND ua.area_id IN (${scope.areaIds.join(",")}) ORDER BY u.role DESC, u.name`,
        ),
        demo: config.demo,
        ai: Boolean(getAiProvider()),
        voice: Boolean(getAiProvider()?.speech),
    };
}

catalogsRouter.get("/", (req, res) => {
    res.json(readCatalogs(req.scope!));
});

// --- Ajustes del área ---

catalogsRouter.get("/settings", requireAreaAdmin, requireArea, (req, res) => {
    res.json(getAreaSettings(req.scope!.areaId));
});

catalogsRouter.patch("/settings", requireAreaAdmin, requireArea, (req, res) => {
    const input = z
        .object({
            groupingMinutes: z.number().int().min(1).max(60),
            taskDueDays: z.number().int().min(1).max(60),
            duplicateHours: z.number().int().min(1).max(336),
        })
        .partial()
        .parse(req.body);
    updateAreaSettings(req.scope!.areaId, input);
    res.json(getAreaSettings(req.scope!.areaId));
});

const nameField = z.string().trim().min(1, "Escribe el nombre").max(120);

// --- Clientes (globales) ---

catalogsRouter.post("/clients", requireAreaAdmin, (req, res) => {
    const { name } = z.object({ name: nameField }).parse(req.body);
    if (db.get("SELECT 1 FROM clients WHERE name = ?", name)) throw new HttpError(409, "Ya existe un cliente con ese nombre");
    const { id } = db.run("INSERT INTO clients (name, created_at) VALUES (?, ?)", name, nowIso());
    emitToAll("catalogs");
    res.status(201).json({ id, name, active: true });
});

catalogsRouter.patch("/clients/:id", requireSuperAdmin, (req, res) => {
    const id = idParam(req);
    const input = z.object({ name: nameField.optional(), active: z.boolean().optional() }).parse(req.body);
    if (!db.get("SELECT 1 FROM clients WHERE id = ?", id)) throw notFound("Cliente");
    if (input.name !== undefined) {
        if (db.get("SELECT 1 FROM clients WHERE name = ? AND id != ?", input.name, id)) throw new HttpError(409, "Ya existe un cliente con ese nombre");
        db.run("UPDATE clients SET name = ? WHERE id = ?", input.name, id);
    }
    if (input.active !== undefined) db.run("UPDATE clients SET active = ? WHERE id = ?", input.active, id);
    emitToAll("catalogs");
    res.json({ ok: true });
});

catalogsRouter.delete("/clients/:id", requireSuperAdmin, (req, res) => {
    const id = idParam(req);
    if (!db.get("SELECT 1 FROM clients WHERE id = ?", id)) throw notFound("Cliente");
    const uses = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM incident_clients WHERE client_id = ?", id)!.total;
    if (uses > 0) throw new HttpError(409, `Este cliente se usa en ${uses} ${uses === 1 ? "registro" : "registros"} de la bitácora. Desactívalo para que ya no aparezca al capturar, o únelo con otro.`);
    db.run("DELETE FROM clients WHERE id = ?", id);
    emitToAll("catalogs");
    res.json({ ok: true });
});

/** "ABU" y "Hotel ABU" son el mismo cliente: todo lo del primero pasa al segundo. */
catalogsRouter.post("/clients/:id/merge", requireSuperAdmin, (req, res) => {
    const id = idParam(req);
    const { intoId } = z.object({ intoId: z.number().int().positive() }).parse(req.body);
    if (intoId === id) throw badRequest("Elige un registro distinto");
    if (!db.get("SELECT 1 FROM clients WHERE id = ?", id) || !db.get("SELECT 1 FROM clients WHERE id = ?", intoId)) throw notFound("Cliente");
    db.tx(() => {
        db.run("UPDATE OR IGNORE incident_clients SET client_id = ? WHERE client_id = ?", intoId, id);
        db.run("DELETE FROM clients WHERE id = ?", id);
    });
    emitToAll("catalogs");
    emitToAll("incidents");
    res.json({ ok: true });
});

// --- Catálogos del área ---

const areaWrite = [requireAreaAdmin, requireArea] as ((req: Request, res: Response, next: NextFunction) => void)[];

function inArea(table: string, id: number, areaId: number) {
    if (!db.get(`SELECT 1 FROM ${table} WHERE id = ? AND area_id = ?`, id, areaId)) throw notFound("Registro");
}

catalogsRouter.post("/:kind", areaWrite, (req: Request, res: Response) => {
    const kind = areaKind(req.params.kind);
    const areaId = req.scope!.areaId;
    const { name } = z.object({ name: nameField }).parse(req.body);
    if (db.get(`SELECT 1 FROM ${kind.table} WHERE name = ? AND area_id = ?`, name, areaId)) throw new HttpError(409, `Ya existe un ${kind.label} con ese nombre en esta área`);
    const { id } = db.run(`INSERT INTO ${kind.table} (area_id, name, created_at) VALUES (?, ?, ?)`, areaId, name, nowIso());
    emitToAll("catalogs");
    res.status(201).json({ id, name, active: true });
});

catalogsRouter.patch("/:kind/:id", areaWrite, (req: Request, res: Response) => {
    const kind = areaKind(req.params.kind);
    const id = idParam(req);
    const areaId = req.scope!.areaId;
    const input = z.object({ name: nameField.optional(), active: z.boolean().optional() }).parse(req.body);
    inArea(kind.table, id, areaId);
    if (input.name !== undefined) {
        if (db.get(`SELECT 1 FROM ${kind.table} WHERE name = ? AND area_id = ? AND id != ?`, input.name, areaId, id)) throw new HttpError(409, `Ya existe un ${kind.label} con ese nombre en esta área`);
        db.run(`UPDATE ${kind.table} SET name = ? WHERE id = ?`, input.name, id);
    }
    if (input.active !== undefined) db.run(`UPDATE ${kind.table} SET active = ? WHERE id = ?`, input.active, id);
    emitToAll("catalogs");
    res.json({ ok: true });
});

catalogsRouter.delete("/:kind/:id", areaWrite, (req: Request, res: Response) => {
    const kind = areaKind(req.params.kind);
    const id = idParam(req);
    inArea(kind.table, id, req.scope!.areaId);
    const uses = kind.uses.reduce((sum, use) => sum + db.get<{ total: number }>(`SELECT COUNT(*) AS total FROM ${use.table} WHERE ${use.column} = ?`, id)!.total, 0);
    if (uses > 0) throw new HttpError(409, `Este ${kind.label} se usa en ${uses} ${uses === 1 ? "registro" : "registros"} de la bitácora. Desactívalo para que ya no aparezca al capturar, o únelo con otro.`);
    db.run(`DELETE FROM ${kind.table} WHERE id = ?`, id);
    emitToAll("catalogs");
    res.json({ ok: true });
});

catalogsRouter.post("/:kind/:id/merge", areaWrite, (req: Request, res: Response) => {
    const kind = areaKind(req.params.kind);
    const id = idParam(req);
    const areaId = req.scope!.areaId;
    const { intoId } = z.object({ intoId: z.number().int().positive() }).parse(req.body);
    if (intoId === id) throw badRequest("Elige un registro distinto");
    inArea(kind.table, id, areaId);
    inArea(kind.table, intoId, areaId);
    db.tx(() => {
        for (const use of kind.uses) {
            if (use.link) db.run(`UPDATE OR IGNORE ${use.table} SET ${use.column} = ? WHERE ${use.column} = ?`, intoId, id);
            else db.run(`UPDATE ${use.table} SET ${use.column} = ? WHERE ${use.column} = ?`, intoId, id);
        }
        db.run(`DELETE FROM ${kind.table} WHERE id = ?`, id);
    });
    emitToAll("catalogs");
    emitToAll("incidents");
    res.json({ ok: true });
});
