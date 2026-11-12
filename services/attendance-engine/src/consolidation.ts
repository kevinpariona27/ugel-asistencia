import type { Pool, QueryResult } from "pg";

export interface DaySummary {
  presentes: number;
  faltas: number;
  total: number;
  version: number;
}

/**
 * Consolidacion minima del walking skeleton: cuenta marcaciones IN del dia.
 * I-3 la sustituye por reglas completas (jornadas, tolerancias, feriados, incidencias RSG 326-2017).
 */
export async function consolidateDay(
  pool: Pool,
  ieId: string,
  day: string,
): Promise<DaySummary> {
  const res: QueryResult<{ marcadas: string; total: string }> = await pool.query(
    `SELECT
       COUNT(DISTINCT CASE WHEN type = 'IN' THEN user_pin END) AS marcadas,
       (SELECT COUNT(*) FROM docentes_skeleton WHERE ie_id = $1) AS total
     FROM marcaciones
     WHERE ie_id = $2 AND device_timestamp::date = $3 AND status = 'ACCEPTED'`,
    [ieId, ieId, day],
  );
  const marcadas = Number(res.rows[0]?.marcadas ?? 0);
  const total = Number(res.rows[0]?.total ?? 0);
  return { presentes: marcadas, faltas: Math.max(0, total - marcadas), total, version: marcadas };
}
