import { Router } from "express";
import { announceChange } from "../incidents.ts";
import { applySyncOp, pruneSyncOps, syncBatch } from "../offlineSync.ts";

/**
 * Cola de lo capturado en el teléfono. Cada registro trae su área, así que no
 * pasa por el scope de la cabecera: se valida uno por uno en offlineSync.ts.
 */
export const syncRouter = Router();

syncRouter.post("/", (req, res) => {
    const { ops } = syncBatch.parse(req.body);
    const results = ops.map((op) => applySyncOp(req.user!, op));
    if (results.some((result) => result.status === "applied" || result.status === "conflict")) announceChange();
    pruneSyncOps();
    res.json({ results });
});
