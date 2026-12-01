import { Router } from "express";
import { requireArea, requireAreaAdmin } from "../scope.ts";
import { LIVE } from "./samples.ts";
import { simulateReport } from "./simulate.ts";

/** Sólo existe con DEMO_MODE=true. */
export const demoRouter = Router();
demoRouter.use(requireAreaAdmin, requireArea);

let next = 0;

demoRouter.post("/report", async (req, res) => {
    const report = LIVE[next++ % LIVE.length]!;
    // Se fecha unos segundos atrás para que todos sus mensajes ya hayan "ocurrido".
    const stored = await simulateReport(report, new Date(Date.now() - 70_000), req.scope!.areaId);
    res.json({ stored, from: report.name });
});
