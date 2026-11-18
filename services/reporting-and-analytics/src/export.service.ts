import { Injectable } from "@nestjs/common";
import { createHash } from "crypto";
import { getPool, type ReporteGenerado } from "./db";
import type { Formato01Reporte, Formato02Reporte } from "./format-generator";

@Injectable()
export class ExportService {
  /**
   * Serializa un Formato 01 (Anexo 03) a CSV compatible con Excel y calcula su checksum SHA-256 inmutable.
   */
  async exportFormato01ToCsv(report: Formato01Reporte, generadoPor = "SISTEMA"): Promise<{
    filename: string;
    csv: string;
    checksumSha256: string;
    recordId: number;
  }> {
    const filename = `Formato_01_Anexo_03_${report.ieId}_${report.periodo}.csv`;
    const lines: string[] = [];

    // Encabezado normativo R.S.G. 326-2017
    lines.push(`"FORMATO 01 - ANEXO 03: REPORTE MENSUAL DE ASISTENCIA Y PERMANENCIA DEL PERSONAL"`);
    lines.push(`"NORMA:","${report.norma}","DRE:","${report.dre}","UGEL:","${report.ugel}"`);
    lines.push(`"INSTITUCION EDUCATIVA:","${report.ieId} - ${report.ieNombre}","PERIODO:","${report.periodo}","FECHA REMISION:","${report.fechaRemision}"`);
    lines.push(`"NOTA:","${report.leyendaNormativa}"`);
    if (report.esReporteSinDatos) {
      lines.push(`"ESTADO:","SIN DATOS REPORTADOS EN EL PERIODO (RF-12)"`);
    }
    lines.push("");

    // Columnas
    lines.push(`"Item","DNI","Apellidos y Nombres","Cargo","Jornada (h)","Días Laborados","Inasist. Justif.","Inasist. Injustif.","Tardanzas (min)","Permisos Sin Goce (h)","Huelga/Paraliz. (días)","Observaciones"`);

    for (const f of report.filas) {
      lines.push(
        `"${f.item}","${f.dni}","${f.apellidosNombres}","${f.cargo}",${f.jornadaLaboralHoras},${f.diasLaborados},${f.inasistenciasJustificadas},${f.inasistenciasInjustificadas},${f.tardanzasMinutos},${f.permisosSinGoceHoras},${f.huelgaDias},"${f.observaciones}"`,
      );
    }

    const csvContent = "\uFEFF" + lines.join("\r\n"); // UTF-8 BOM
    const checksum = createHash("sha256").update(csvContent, "utf8").digest("hex");

    const pool = getPool();
    const res = await pool.query(
      `INSERT INTO reportes_generados (
         tipo, ie_id, periodo, formato, checksum_sha256, contenido, generado_por, generado_at
       ) VALUES ($1, $2, $3, 'CSV', $4, $5, $6, now())
       RETURNING id`,
      ["FORMATO_01", report.ieId, report.periodo, checksum, csvContent, generadoPor],
    );

    return {
      filename,
      csv: csvContent,
      checksumSha256: checksum,
      recordId: Number(res.rows[0]?.id),
    };
  }

  /**
   * Serializa un Formato 02 (Anexo 04) a CSV para liquidación de descuentos de planilla.
   */
  async exportFormato02ToCsv(report: Formato02Reporte, generadoPor = "SISTEMA"): Promise<{
    filename: string;
    csv: string;
    checksumSha256: string;
    recordId: number;
  }> {
    const filename = `Formato_02_Anexo_04_${report.ieId}_${report.periodo}.csv`;
    const lines: string[] = [];

    // Encabezado normativo R.S.G. 326-2017
    lines.push(`"FORMATO 02 - ANEXO 04: REPORTE DE ASISTENCIA PARA DESCUENTOS (PLANILLA MENSUAL)"`);
    lines.push(`"NORMA:","${report.norma}","DRE:","${report.dre}","UGEL:","${report.ugel}"`);
    lines.push(`"INSTITUCION EDUCATIVA:","${report.ieId} - ${report.ieNombre}","PERIODO:","${report.periodo}","FECHA REMISION:","${report.fechaRemision}"`);
    lines.push(`"PLAZO MAXIMO REMISION:","${report.plazoRemisionDiasHabiles} días hábiles (RF-11)","CUMPLIDO:","${report.remitidoDentroDePlazo ? 'SI' : 'NO'}"`);
    lines.push(`"TOTAL DESCUENTO IE:","S/ ${report.totalDescuentoIeSoles.toFixed(2)}"`);
    lines.push(`"NOTA:","${report.leyendaNormativa}"`);
    lines.push("");

    // Columnas
    lines.push(`"Item","DNI","Apellidos y Nombres","Cargo","Jornada (h)","Remun. Base (S/)","Tardanzas (min)","Desc. Tardanzas (S/)","Inasist. (días)","Desc. Inasist. (S/)","Permiso Sin Goce (h)","Desc. Permiso (S/)","Huelga (días)","Desc. Huelga (S/)","Total Descuento (S/)"`);

    for (const f of report.filas) {
      lines.push(
        `"${f.item}","${f.dni}","${f.apellidosNombres}","${f.cargo}",${f.jornadaLaboralHoras},${f.remuneracionBaseSoles.toFixed(2)},${f.minutosTardanza},${f.descuentoTardanzasSoles.toFixed(2)},${f.diasInasistencia},${f.descuentoInasistenciasSoles.toFixed(2)},${f.horasPermisoSinGoce},${f.descuentoPermisosSinGoceSoles.toFixed(2)},${f.diasHuelga},${f.descuentoHuelgaSoles.toFixed(2)},${f.totalDescuentoSoles.toFixed(2)}"`,
      );
    }

    const csvContent = "\uFEFF" + lines.join("\r\n");
    const checksum = createHash("sha256").update(csvContent, "utf8").digest("hex");

    const pool = getPool();
    const res = await pool.query(
      `INSERT INTO reportes_generados (
         tipo, ie_id, periodo, formato, checksum_sha256, contenido, generado_por, generado_at
       ) VALUES ($1, $2, $3, 'CSV', $4, $5, $6, now())
       RETURNING id`,
      ["FORMATO_02", report.ieId, report.periodo, checksum, csvContent, generadoPor],
    );

    return {
      filename,
      csv: csvContent,
      checksumSha256: checksum,
      recordId: Number(res.rows[0]?.id),
    };
  }

  async getReportByChecksum(checksum: string): Promise<ReporteGenerado | null> {
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT id, tipo, ie_id, periodo, formato, checksum_sha256, contenido, generado_por, generado_at
       FROM reportes_generados
       WHERE checksum_sha256 = $1`,
      [checksum],
    );
    return rows[0] ?? null;
  }
}
