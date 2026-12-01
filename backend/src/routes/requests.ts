import { Router } from "express";
import { z } from "zod";
import { announceChange } from "../incidents.ts";
import { requireArea, requireAreaAdmin } from "../scope.ts";
import { listTaskRequests, pendingRequestCount, resolveTaskRequest } from "../taskRequests.ts";
import { dateString, idParam, queryString } from "./helpers.ts";

/** La bandeja de apelaciones y correcciones del admin. */
export const requestsRouter = Router();
requestsRouter.use(requireAreaAdmin);

requestsRouter.get("/", (req, res) => {
    res.json(listTaskRequests(req.scope!, queryString(req.query.status) === "resolved" ? "resolved" : "pending"));
});

requestsRouter.get("/count", (req, res) => {
    res.json({ pending: pendingRequestCount(req.scope!) });
});

requestsRouter.post("/:id/resolve", requireArea, (req, res) => {
    const input = z
        .object({
            decision: z.enum(["accept", "reject"]),
            note: z.string().trim().max(1000).optional(),
            actionTypeId: z.number().int().positive().optional(),
            topic: z.string().trim().min(1, "Escribe qué debe hacer").max(2000).optional(),
            assigneeId: z.number().int().positive().optional(),
            dueDate: dateString.nullable().optional(),
        })
        .parse(req.body);
    resolveTaskRequest(req.scope!, idParam(req), input);
    announceChange();
    res.json({ ok: true });
});
