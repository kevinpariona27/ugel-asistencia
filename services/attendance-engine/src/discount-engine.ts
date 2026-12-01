import { Injectable } from "@nestjs/common";
import type { Pool } from "pg";
import { getPool } from "./db";

export interface MonthlyDiscountSummary {
  periodo: string; // "YYYY-MM"
  ieId: string;
  docentePin: string;
  remuneracionBase: number;
  minutosTardanza: number;
  diasFalta: number;
  horasPermisoSinGoce: number;
  diasHuelga: number;
  totalDescuentoSoles: number;
  detalles: {
    cuotaDiaria: number;
    cuotaHora: number;
    cuotaMinuto: number;
    desglose: Array<{
      concepto: string;
      cantidad: number;
      unidad: string;
      descuento: number;
      reglaAplicada: string;
    }>;
  };
}

@Injectable()
export class DiscountEngine {
  constructor(private readonly pool?: Pool) {}

  private getDb(): Pool {
    return this.pool ?? getPool();
  }

  /**
   * Liquida los descuentos del mes por docente e IE según R.S.G. N° 326-2017-MINEDU.
   * Aplica solo sobre incidencias RESUELTAS y no justificadas.
   */
  async calcularDescuentoDocente(
    periodo: string,
    ieId: string,
    docentePin: string,
  ): Promise<MonthlyDiscountSummary> {
    const pool = this.getDb();

    // 1. Obtiene remuneración del docente
    const docRes = await pool.query(
      `SELECT remuneracion FROM docentes_skeleton WHERE ie_id = $1 AND docente_pin = $2`,
      [ieId, docentePin],
    );
    const remuneracion = Number(docRes.rows[0]?.remuneracion ?? 3100.0);

    // 2. Obtiene horas de jornada diaria
    const jRes = await pool.query(
      `SELECT horas_jornada_diaria FROM jornadas_laborales WHERE ie_id = $1 LIMIT 1`,
      [ieId],
    );
    const horasJornada = Number(jRes.rows[0]?.horas_jornada_diaria ?? 6);

    const cuotaDiaria = Number((remuneracion / 30).toFixed(2));
    const cuotaHora = Number((cuotaDiaria / horasJornada).toFixed(2));
    const cuotaMinuto = Number((cuotaHora / 60).toFixed(4));

    // 3. Consulta incidencias del periodo
    const startPeriod = `${periodo}-01`;
    const incRes = await pool.query(
      `SELECT tipo, minutos_tardanza, regla_aplicada, estado
       FROM incidencias
       WHERE ie_id = $1 AND docente_pin = $2 AND to_char(fecha, 'YYYY-MM') = $3
         AND estado != 'JUSTIFICADA'`,
      [ieId, docentePin, periodo],
    );

    let minutosTardanza = 0;
    let diasFalta = 0;
    let diasHuelga = 0;

    for (const row of incRes.rows) {
      if (row.tipo === "TARDANZA") {
        minutosTardanza += Number(row.minutos_tardanza);
      } else if (row.tipo === "FALTA_INJUSTIFICADA") {
        diasFalta += 1;
      } else if (row.tipo === "HUELGA") {
        diasHuelga += 1;
      }
    }

    // 4. Consulta permisos particulares sin goce
    const permRes = await pool.query(
      `SELECT horas_descuento
       FROM permisos_justificaciones
       WHERE ie_id = $1 AND docente_pin = $2
         AND tipo = 'PERMISO_SIN_GOCE' AND estado = 'APROBADO'
         AND to_char(fecha_inicio, 'YYYY-MM') = $3`,
      [ieId, docentePin, periodo],
    );

    let horasPermisoSinGoce = 0;
    for (const r of permRes.rows) {
      horasPermisoSinGoce += Number(r.horas_descuento ?? 0);
    }

    // 5. Liquidación matemática
    const descTardanzas = Number((minutosTardanza * cuotaMinuto).toFixed(2));
    const descFaltas = Number((diasFalta * cuotaDiaria).toFixed(2));
    const descPermisos = Number((horasPermisoSinGoce * cuotaHora).toFixed(2));
    const descHuelga = Number((diasHuelga * cuotaDiaria).toFixed(2));
    const totalDescuento = Number((descTardanzas + descFaltas + descPermisos + descHuelga).toFixed(2));

    const desglose = [
      {
        concepto: "TARDANZAS",
        cantidad: minutosTardanza,
        unidad: "minutos",
        descuento: descTardanzas,
        reglaAplicada: "RSG-326-ART-TARDANZA",
      },
      {
        concepto: "INASISTENCIA_INJUSTIFICADA",
        cantidad: diasFalta,
        unidad: "dias",
        descuento: descFaltas,
        reglaAplicada: "RSG-326-ART-INASISTENCIA",
      },
      {
        concepto: "PERMISO_SIN_GOCE",
        cantidad: horasPermisoSinGoce,
        unidad: "horas",
        descuento: descPermisos,
        reglaAplicada: "RSG-326-ART-PERMISO-SIN-GOCE",
      },
      {
        concepto: "HUELGA_PARALIZACION",
        cantidad: diasHuelga,
        unidad: "dias",
        descuento: descHuelga,
        reglaAplicada: "RSG-326-ANEXO-04-HUELGA",
      },
    ].filter((item) => item.cantidad > 0);

    const summary: MonthlyDiscountSummary = {
      periodo,
      ieId,
      docentePin,
      remuneracionBase: remuneracion,
      minutosTardanza,
      diasFalta,
      horasPermisoSinGoce,
      diasHuelga,
      totalDescuentoSoles: totalDescuento,
      detalles: {
        cuotaDiaria,
        cuotaHora,
        cuotaMinuto,
        desglose,
      },
    };

    // 6. Persiste en descuentos_liquidados
    await pool.query(
      `INSERT INTO descuentos_liquidados (
         periodo, ie_id, docente_pin, minutos_tardanza, dias_falta,
         horas_permiso_sin_goce, dias_huelga, total_descuento_soles, detalles
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (periodo, ie_id, docente_pin) DO UPDATE
         SET minutos_tardanza = EXCLUDED.minutos_tardanza,
             dias_falta = EXCLUDED.dias_falta,
             horas_permiso_sin_goce = EXCLUDED.horas_permiso_sin_goce,
             dias_huelga = EXCLUDED.dias_huelga,
             total_descuento_soles = EXCLUDED.total_descuento_soles,
             detalles = EXCLUDED.detalles,
             calculado_at = now()`,
      [
        periodo,
        ieId,
        docentePin,
        minutosTardanza,
        diasFalta,
        horasPermisoSinGoce,
        diasHuelga,
        totalDescuento,
        JSON.stringify(summary.detalles),
      ],
    );

    return summary;
  }
}
