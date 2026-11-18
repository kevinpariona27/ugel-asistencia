import type { Pool, PoolClient, QueryResult } from "pg";

export interface DaySummary {
  presentes: number;
  tardanzas: number;
  faltas: number;
  total: number;
  version: number;
}

/**
 * Consolidación diaria de asistencia del attendance-engine (I-3).
 * Calcula presentes, tardanzas y faltas con base en marcaciones aceptadas e incidencias normativas.
 */
export async function consolidateDay(
  db: Pool | PoolClient,
  ieId: string,
  day: string,
): Promise<DaySummary> {
  const res: QueryResult<{ marcadas: string; tardanzas: string; total: string }> = await db.query(
    `SELECT
       COUNT(DISTINCT CASE WHEN m.type = 'IN' THEN m.user_pin END) AS marcadas,
       (SELECT COUNT(*) FROM incidencias i WHERE i.ie_id = $1 AND i.fecha = $3 AND i.tipo = 'TARDANZA') AS tardanzas,
       (SELECT COUNT(*) FROM docentes_skeleton d WHERE d.ie_id = $1) AS total
     FROM marcaciones m
     WHERE m.ie_id = $2 AND m.device_timestamp::date = $3 AND m.status = 'ACCEPTED'`,
    [ieId, ieId, day],
  );

  const marcadas = Number(res.rows[0]?.marcadas ?? 0);
  const tardanzas = Number(res.rows[0]?.tardanzas ?? 0);
  const total = Number(res.rows[0]?.total ?? 0);
  const faltas = Math.max(0, total - marcadas);

  // Versionado incremental en consolidaciones_diarias para auditoría y determinismo
  const vRes = await db.query(
    `INSERT INTO consolidaciones_diarias (ie_id, fecha, presentes, faltas, total, version, updated_at)
     VALUES ($1, $2, $3, $4, $5, 1, now())
     ON CONFLICT (ie_id, fecha) DO UPDATE
       SET presentes = EXCLUDED.presentes,
           faltas = EXCLUDED.faltas,
           total = EXCLUDED.total,
           version = consolidaciones_diarias.version + 1,
           updated_at = now()
     RETURNING version`,
    [ieId, day, marcadas, faltas, total],
  );

  const version = Number(vRes.rows[0]?.version ?? 1);
  return { presentes: marcadas, tardanzas, faltas, total, version };
}
