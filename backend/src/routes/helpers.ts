import type { Request } from "express";
import { z } from "zod";
import { badRequest } from "../errors.ts";

export const idParam = (req: Request, name = "id"): number => {
    const value = Number(req.params[name]);
    if (!Number.isInteger(value) || value <= 0) throw badRequest("Identificador inválido");
    return value;
};

export const queryNumber = (value: unknown): number | undefined => {
    const number = Number(value);
    return typeof value === "string" && value !== "" && Number.isInteger(number) ? number : undefined;
};

export const queryString = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

export const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida");
export const ids = z.array(z.number().int().positive()).max(50).default([]);

export const incidentFields = {
    description: z.string().trim().min(1, "Escribe la descripción").max(5000),
    reportedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "Fecha de reporte inválida").transform((value) => new Date(value).toISOString()),
    correctChat: z.boolean().nullable().default(null),
    reporter: z.string().trim().max(120).default("N/A"),
    categoryId: z.number().int().positive().nullable().default(null),
    priority: z.enum(["alta", "media", "baja"]).default("media"),
    clientIds: ids,
    departmentIds: ids,
    notes: z.string().trim().max(5000).default(""),
};

export const taskFields = {
    actionTypeId: z.number().int().positive("Elige el tipo de acción"),
    topic: z.string().trim().min(1, "Describe qué debe hacer la supervisora").max(2000),
    assigneeId: z.number().int().positive("Elige a la persona responsable"),
    dueDate: dateString.nullable().default(null),
};
