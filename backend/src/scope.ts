import type { NextFunction, Request, Response } from "express";
import type { SessionUser } from "./auth.ts";
import { db } from "./db/database.ts";
import { HttpError } from "./errors.ts";

/**
 * El "scope" de área, como un global scope de Laravel.
 *
 * Toda consulta de datos por área pasa por aquí: las rutas no leen el área del
 * cuerpo ni de los parámetros, sino de `req.scope`, que ya validó que el usuario
 * la tiene asignada. Los identificadores interpolados son enteros salidos de la
 * base, nunca texto del cliente.
 */
export interface AreaRef {
    id: number;
    name: string;
    code: string;
}

export function userAreas(userId: number): AreaRef[] {
    return db.all<AreaRef>(
        `SELECT a.id, a.name, a.code FROM user_areas ua JOIN areas a ON a.id = ua.area_id
         WHERE ua.user_id = ? AND a.active = 1 ORDER BY a.name`,
        userId,
    );
}

/** "Todas las áreas" sólo existe para un admin que las tiene todas asignadas, de forma explícita. */
export function canViewAllAreas(user: Pick<SessionUser, "role">, areas: AreaRef[]): boolean {
    if (user.role !== "admin" || areas.length < 2) return false;
    const active = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM areas WHERE active = 1")!.total;
    return areas.length === active;
}

export class AreaScope {
    readonly user: SessionUser;
    /** Áreas que el usuario tiene asignadas. */
    readonly allowed: AreaRef[];
    /** Área elegida; nulo en "Todas las áreas". */
    readonly current: AreaRef | null;

    constructor(user: SessionUser, allowed: AreaRef[], current: AreaRef | null) {
        this.user = user;
        this.allowed = allowed;
        this.current = current;
    }

    get isAll(): boolean {
        return this.current === null;
    }

    get isAdmin(): boolean {
        return this.user.role === "admin";
    }

    get areaIds(): number[] {
        return this.current ? [this.current.id] : this.allowed.map((area) => area.id);
    }

    /** El área de trabajo; las escrituras la exigen. */
    get areaId(): number {
        if (!this.current) throw new HttpError(409, "Elige un área para hacer esto");
        return this.current.id;
    }

    /** `alias.area_id IN (…)`: el scope básico de cualquier tabla con área. */
    on(alias: string): string {
        const ids = this.areaIds;
        return ids.length ? `${alias}.area_id IN (${ids.join(",")})` : "0";
    }

    /** Incidencias que este usuario puede ver: las del área o, si supervisa, las de sus tareas. */
    incidents(alias = "i"): string {
        if (this.isAdmin) return this.on(alias);
        return `${this.on(alias)} AND EXISTS (SELECT 1 FROM tasks vt WHERE vt.incident_id = ${alias}.id AND vt.assignee_id = ${this.user.id})`;
    }

    /** Tareas que este usuario puede ver: las del área o, si supervisa, las suyas. */
    tasks(alias = "t"): string {
        if (this.isAdmin) return this.on(alias);
        return `${this.on(alias)} AND ${alias}.assignee_id = ${this.user.id}`;
    }
}

declare global {
    namespace Express {
        interface Request {
            scope?: AreaScope;
        }
    }
}

/** Construye el scope desde `X-Area-Id` (`3` o `all`) o `?area=` para lo que no manda cabeceras. */
export function resolveScope(user: SessionUser, raw: unknown): AreaScope {
    const allowed = userAreas(user.id);
    if (allowed.length === 0) throw new HttpError(403, "No tienes ningún área activa asignada");

    if (raw === "all") {
        if (!canViewAllAreas(user, allowed)) throw new HttpError(403, "No tienes acceso a todas las áreas");
        return new AreaScope(user, allowed, null);
    }
    if (raw === undefined || raw === null || raw === "") {
        if (allowed.length === 1) return new AreaScope(user, allowed, allowed[0]!);
        throw new HttpError(400, "Elige un área para continuar");
    }
    const current = allowed.find((area) => area.id === Number(raw));
    if (!current) throw new HttpError(403, "No tienes acceso a esa área");
    return new AreaScope(user, allowed, current);
}

export function withScope(req: Request, _res: Response, next: NextFunction) {
    req.scope = resolveScope(req.user!, req.headers["x-area-id"] ?? req.query.area);
    next();
}

/** Bandeja, catálogos y cualquier escritura se hacen dentro de un área concreta. */
export function requireArea(req: Request, _res: Response, next: NextFunction) {
    if (req.scope!.isAll) throw new HttpError(409, "Elige un área para hacer esto");
    next();
}

export function writesNeedArea(req: Request, _res: Response, next: NextFunction) {
    if (req.method !== "GET" && req.scope!.isAll) throw new HttpError(409, "Elige un área para hacer esto");
    next();
}

/** El admin del área: todo menos lo que es de toda la app. */
export function requireAreaAdmin(req: Request, _res: Response, next: NextFunction) {
    if (!req.scope!.isAdmin) throw new HttpError(403, "Sólo un administrador del área puede hacer esto");
    next();
}

export function folioLabel(code: string, folio: number): string {
    return `${code}-${String(folio).padStart(4, "0")}`;
}

/** Enlace que, al abrirse desde un aviso, entra primero al área correcta. */
export function areaLink(path: string, areaId: number): string {
    return `${path}${path.includes("?") ? "&" : "?"}area=${areaId}`;
}

/** Quién está en un área y puede recibir tareas. */
export function isInArea(userId: number, areaId: number): boolean {
    return Boolean(
        db.get("SELECT 1 FROM user_areas ua JOIN users u ON u.id = ua.user_id WHERE ua.user_id = ? AND ua.area_id = ? AND u.active = 1", userId, areaId),
    );
}
