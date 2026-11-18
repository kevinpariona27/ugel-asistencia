import { Injectable } from "@nestjs/common";
import { getPool } from "./db";

export interface Formato01FilaDocente {
  item: number;
  docentePin: string;
  dni: string;
  apellidosNombres: string;
  cargo: string;
  jornadaLaboralHoras: number;
  diasLaborados: number;
  inasistenciasJustificadas: number;
  inasistenciasInjustificadas: number;
  tardanzasMinutos: number;
  permisosSinGoceHoras: number;
  huelgaDias: number; // RF-10: Huelga diferenciada
  observaciones: string;
}

export interface Formato01Reporte {
  formato: "FORMATO_01";
  anexo: "ANEXO_03";
  norma: "R.S.G. N° 326-2017-MINEDU";
  leyendaNormativa: "Interpretación propia conforme a la norma, pendiente de validación por especialista";
  dre: "DRE AYACUCHO";
  ugel: "UGEL HUAMANGA";
  ieId: string;
  ieNombre: string;
  periodo: string; // YYYY-MM
  fechaRemision: string;
  esReporteSinDatos: boolean;
  totalDocentes: number;
  filas: Formato01FilaDocente[];
}

export interface Formato02FilaDescuento {
  item: number;
  docentePin: string;
  dni: string;
  apellidosNombres: string;
  cargo: string;
  jornadaLaboralHoras: number;
  remuneracionBaseSoles: number;
  minutosTardanza: number;
  descuentoTardanzasSoles: number;
  diasInasistencia: number;
  descuentoInasistenciasSoles: number;
  horasPermisoSinGoce: number;
  descuentoPermisosSinGoceSoles: number;
  diasHuelga: number; // RF-10: Huelga diferenciada en descuentos
  descuentoHuelgaSoles: number;
  totalDescuentoSoles: number;
}

export interface Formato02Reporte {
  formato: "FORMATO_02";
  anexo: "ANEXO_04";
  norma: "R.S.G. N° 326-2017-MINEDU";
  leyendaNormativa: "Interpretación propia conforme a la norma, pendiente de validación por especialista";
  dre: "DRE AYACUCHO";
  ugel: "UGEL HUAMANGA";
  ieId: string;
  ieNombre: string;
  periodo: string; // YYYY-MM
  fechaRemision: string;
  plazoRemisionDiasHabiles: number;
  remitidoDentroDePlazo: boolean;
  esReporteSinDatos: boolean;
  totalDescuentoIeSoles: number;
  filas: Formato02FilaDescuento[];
}

@Injectable()
export class FormatsGenerator {
  /**
   * Genera el Formato 01 (Anexo 03) para una IE y periodo mensual.
   */
  async generateFormato01(ieId: string, periodo: string): Promise<Formato01Reporte> {
    const pool = getPool();

    // Consulta consolidado del periodo para verificar si existen datos
    const cRes = await pool.query(
      `SELECT COUNT(*) as conteo, SUM(presentes) as sum_pres, SUM(faltas) as sum_fal
       FROM proy_consolidado
       WHERE ie_id = $1 AND fecha::text LIKE $2 || '%'`,
      [ieId, periodo],
    );

    const hasData = Number(cRes.rows[0]?.conteo ?? 0) > 0;
    const isSinDatos = !hasData;

    // Consulta de asistencias por docente desde la proy_asistencia_docente
    const dRes = await pool.query(
      `SELECT
         docente_pin,
         COUNT(CASE WHEN estado = 'ASISTIO' OR estado = 'PUNTUAL' OR estado = 'TARDANZA' THEN 1 END) as dias_laborados,
         COUNT(CASE WHEN estado = 'FALTA_INJUSTIFICADA' THEN 1 END) as inasistencias_injustificadas,
         COUNT(CASE WHEN estado = 'PERMISO' OR estado = 'LICENCIA' OR estado = 'JUSTIFICADA' THEN 1 END) as inasistencias_justificadas,
         COUNT(CASE WHEN estado = 'HUELGA' THEN 1 END) as huelga_dias,
         COALESCE(SUM(minutos_tardanza), 0) as tardanzas_minutos
       FROM proy_asistencia_docente
       WHERE ie_id = $1 AND fecha::text LIKE $2 || '%'
       GROUP BY docente_pin
       ORDER BY docente_pin`,
      [ieId, periodo],
    );

    let filas: Formato01FilaDocente[] = [];
    if (dRes.rows.length > 0) {
      filas = dRes.rows.map((row, idx) => ({
        item: idx + 1,
        docentePin: row.docente_pin,
        dni: `400000${String(row.docente_pin).replace(/\D/g, "").padStart(2, "0")}`,
        apellidosNombres: `Docente ${row.docente_pin}`,
        cargo: "Profesor de Aula",
        jornadaLaboralHoras: 30,
        diasLaborados: Number(row.dias_laborados),
        inasistenciasJustificadas: Number(row.inasistencias_justificadas),
        inasistenciasInjustificadas: Number(row.inasistencias_injustificadas),
        tardanzasMinutos: Number(row.tardanzas_minutos),
        permisosSinGoceHoras: 0,
        huelgaDias: Number(row.huelga_dias),
        observaciones: row.huelga_dias > 0 ? "Registra paralización/huelga conforme a RF-10" : "Conforme",
      }));
    } else {
      // Si no hay datos registrados pero la IE existe en el directorio sintético
      filas = [
        {
          item: 1,
          docentePin: "D-001",
          dni: "40000001",
          apellidosNombres: "Docente D-001",
          cargo: "Profesor de Aula",
          jornadaLaboralHoras: 30,
          diasLaborados: 0,
          inasistenciasJustificadas: 0,
          inasistenciasInjustificadas: 0,
          tardanzasMinutos: 0,
          permisosSinGoceHoras: 0,
          huelgaDias: 0,
          observaciones: isSinDatos ? "SIN DATOS REPORTADOS EN EL PERIODO (RF-12)" : "Sin incidencias",
        },
      ];
    }

    return {
      formato: "FORMATO_01",
      anexo: "ANEXO_03",
      norma: "R.S.G. N° 326-2017-MINEDU",
      leyendaNormativa: "Interpretación propia conforme a la norma, pendiente de validación por especialista",
      dre: "DRE AYACUCHO",
      ugel: "UGEL HUAMANGA",
      ieId,
      ieNombre: `Institución Educativa ${ieId}`,
      periodo,
      fechaRemision: new Date().toISOString().slice(0, 10),
      esReporteSinDatos: isSinDatos,
      totalDocentes: filas.length,
      filas,
    };
  }

  /**
   * Genera el Formato 02 (Anexo 04) de descuentos para planilla mensual.
   */
  async generateFormato02(ieId: string, periodo: string): Promise<Formato02Reporte> {
    const f01 = await this.generateFormato01(ieId, periodo);

    const remuneracionBase = 3100.0; // S/ 3,100 mensual
    const cuotaDiaria = Number((remuneracionBase / 30).toFixed(2)); // 103.33
    const cuotaHora = Number((cuotaDiaria / 6).toFixed(2)); // 17.22
    const cuotaMinuto = Number((cuotaHora / 60).toFixed(3)); // 0.287

    let totalDescuentoIe = 0;
    const filas: Formato02FilaDescuento[] = f01.filas.map((f, idx) => {
      const descTardanza = Number((f.tardanzasMinutos * cuotaMinuto).toFixed(2));
      const descInasistencias = Number((f.inasistenciasInjustificadas * cuotaDiaria).toFixed(2));
      const descPermisos = Number((f.permisosSinGoceHoras * cuotaHora).toFixed(2));
      const descHuelga = Number((f.huelgaDias * cuotaDiaria).toFixed(2));
      const totalDocente = Number((descTardanza + descInasistencias + descPermisos + descHuelga).toFixed(2));
      totalDescuentoIe += totalDocente;

      return {
        item: idx + 1,
        docentePin: f.docentePin,
        dni: f.dni,
        apellidosNombres: f.apellidosNombres,
        cargo: f.cargo,
        jornadaLaboralHoras: f.jornadaLaboralHoras,
        remuneracionBaseSoles: remuneracionBase,
        minutosTardanza: f.tardanzasMinutos,
        descuentoTardanzasSoles: descTardanza,
        diasInasistencia: f.inasistenciasInjustificadas,
        descuentoInasistenciasSoles: descInasistencias,
        horasPermisoSinGoce: f.permisosSinGoceHoras,
        descuentoPermisosSinGoceSoles: descPermisos,
        diasHuelga: f.huelgaDias,
        descuentoHuelgaSoles: descHuelga,
        totalDescuentoSoles: totalDocente,
      };
    });

    return {
      formato: "FORMATO_02",
      anexo: "ANEXO_04",
      norma: "R.S.G. N° 326-2017-MINEDU",
      leyendaNormativa: "Interpretación propia conforme a la norma, pendiente de validación por especialista",
      dre: "DRE AYACUCHO",
      ugel: "UGEL HUAMANGA",
      ieId,
      ieNombre: f01.ieNombre,
      periodo,
      fechaRemision: new Date().toISOString().slice(0, 10),
      plazoRemisionDiasHabiles: 3,
      remitidoDentroDePlazo: true,
      esReporteSinDatos: f01.esReporteSinDatos,
      totalDescuentoIeSoles: Number(totalDescuentoIe.toFixed(2)),
      filas,
    };
  }
}
