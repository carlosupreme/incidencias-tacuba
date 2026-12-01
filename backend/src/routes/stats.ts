import { Router } from "express";
import {
    actionTypeCounts, assigneeCounts, comparedCounts, dailyCounts, groupedCounts, isoRange, monthlyHistory, overdueNow, periodSummary, subjectRanking,
} from "../analytics.ts";
import { addDays, isDate, localDate } from "../time.ts";

export const statsRouter = Router();

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * Indicadores de un periodo comparados contra otro (por defecto, el tramo
 * inmediatamente anterior del mismo largo), dentro del área elegida o de todas.
 * Un supervisor ve lo mismo, pero sólo de sus tareas y las incidencias de ellas.
 */
statsRouter.get("/", (req, res) => {
    const scope = req.scope!;
    const today = localDate();
    const to = isDate(req.query.to) ? req.query.to : today;
    const from = isDate(req.query.from) && req.query.from <= to ? req.query.from : addDays(to, -29);
    const length = daysBetween(from, to) + 1;
    const previousTo = isDate(req.query.prevTo) ? req.query.prevTo : addDays(from, -1);
    const previousFrom = isDate(req.query.prevFrom) && req.query.prevFrom <= previousTo ? req.query.prevFrom : addDays(previousTo, 1 - length);

    const range = isoRange(from, to);
    const previous = isoRange(previousFrom, previousTo);

    // Historial fijo de seis meses (el mes en curso incluido), independiente del periodo elegido.
    const [year, month] = today.split("-").map(Number);
    const monthKeys = Array.from({ length: 6 }, (_, index) => localDate(new Date(year!, month! - 6 + index, 1)).slice(0, 7));

    res.json({
        from,
        to,
        previousFrom,
        previousTo,
        current: periodSummary(scope, range, today),
        previous: periodSummary(scope, previous, today),
        byDay: dailyCounts(scope, range),
        previousByDay: dailyCounts(scope, previous),
        byMonth: monthlyHistory(scope, monthKeys),
        byCategory: comparedCounts(scope, "categoria", range, previous),
        byClient: comparedCounts(scope, "cliente", range, previous),
        byDepartment: comparedCounts(scope, "departamento", range, previous),
        byChat: comparedCounts(scope, "grupo", range, previous),
        byArea: scope.isAll ? comparedCounts(scope, "area", range, previous) : [],
        byReporter: groupedCounts(scope, "reportero", range).filter((row) => row.name !== "N/A").slice(0, 8),
        byActionType: actionTypeCounts(scope, range),
        byAssignee: assigneeCounts(scope, range, today),
        overdueNow: overdueNow(scope, today),
        bySubject: subjectRanking(scope, from, to, previousFrom, previousTo),
    });
});
