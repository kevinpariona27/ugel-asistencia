import { describe, expect, it, vi, beforeEach } from "vitest";
import { createHash } from "crypto";
import { CacheService } from "../src/cache.service";
import { ExportService } from "../src/export.service";
import { FormatsGenerator, type Formato01Reporte, type Formato02Reporte } from "../src/format-generator";
import * as db from "../src/db";

describe("I-5 Golden Tests: Formatos MINEDU R.S.G. N° 326-2017 y Cache ADR-012", () => {
  describe("CacheService: Invalidación granular por evento (ADR-012)", () => {
    it("invalida únicamente las claves de la IE y fecha afectada, preservando el resto", () => {
      const cache = new CacheService();

      // Poblamos cache con varias II.EE. y fechas
      cache.set("dash:ie:IE-001:2026-11-18", { data: "ie-001-hoy" });
      cache.set("dash:ie:IE-001:2026-11-17", { data: "ie-001-ayer" });
      cache.set("dash:ie:IE-002:2026-11-18", { data: "ie-002-hoy" });
      cache.set("dash:ugel:2026-11-18", { data: "ugel-hoy" });
      cache.set("report:f01:IE-001:2026-11", { data: "f01-ie-001" });
      cache.set("report:f01:IE-002:2026-11", { data: "f01-ie-002" });

      expect(cache.getStats().totalKeys).toBe(6);

      // Evento de consolidación para IE-001 en fecha 2026-11-18
      const res = cache.invalidateGranular("IE-001", "2026-11-18");

      // Claves invalidadas
      expect(res.invalidatedKeys).toContain("dash:ie:IE-001:2026-11-18");
      expect(res.invalidatedKeys).toContain("dash:ugel:2026-11-18");
      expect(res.invalidatedKeys).toContain("report:f01:IE-001:2026-11");

      // Claves de IE-002 y fechas no afectadas se preservan
      expect(cache.get("dash:ie:IE-002:2026-11-18")).toEqual({ data: "ie-002-hoy" });
      expect(cache.get("report:f01:IE-002:2026-11")).toEqual({ data: "f01-ie-002" });
      expect(cache.get("dash:ie:IE-001:2026-11-17")).toEqual({ data: "ie-001-ayer" });
    });
  });

  describe("FormatsGenerator: Formato 01 (Anexo 03) y Formato 02 (Anexo 04)", () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it("F01-G01: Genera Formato 01 con leyenda normativa obligatoria y huelga diferenciada (RF-10)", async () => {
      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes("FROM proy_consolidado")) {
            return Promise.resolve({ rows: [{ conteo: 1, sum_pres: 15, sum_fal: 2 }] });
          }
          if (sql.includes("FROM proy_asistencia_docente")) {
            return Promise.resolve({
              rows: [
                {
                  docente_pin: "D-001",
                  dias_laborados: 18,
                  inasistencias_justificadas: 1,
                  inasistencias_injustificadas: 1,
                  huelga_dias: 2, // 2 días de huelga
                  tardanzas_minutos: 45,
                },
              ],
            });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(db, "getPool").mockReturnValue(mockPool as any);

      const generator = new FormatsGenerator();
      const report = await generator.generateFormato01("IE-001", "2026-11");

      expect(report.formato).toBe("FORMATO_01");
      expect(report.anexo).toBe("ANEXO_03");
      expect(report.norma).toBe("R.S.G. N° 326-2017-MINEDU");
      expect(report.leyendaNormativa).toBe(
        "Interpretación propia conforme a la norma, pendiente de validación por especialista",
      );
      expect(report.esReporteSinDatos).toBe(false);
      expect(report.filas).toHaveLength(1);

      const f = report.filas[0];
      expect(f.docentePin).toBe("D-001");
      expect(f.diasLaborados).toBe(18);
      expect(f.tardanzasMinutos).toBe(45);
      expect(f.huelgaDias).toBe(2);
      expect(f.observaciones).toContain("huelga");
    });

    it("F02-G01: Genera Formato 02 con cálculo de descuentos y huelga diferenciada", async () => {
      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes("FROM proy_consolidado")) {
            return Promise.resolve({ rows: [{ conteo: 1, sum_pres: 18, sum_fal: 2 }] });
          }
          if (sql.includes("FROM proy_asistencia_docente")) {
            return Promise.resolve({
              rows: [
                {
                  docente_pin: "D-001",
                  dias_laborados: 18,
                  inasistencias_justificadas: 0,
                  inasistencias_injustificadas: 1, // 1 día falta = S/ 103.33
                  huelga_dias: 2, // 2 días huelga = 2 * 103.33 = S/ 206.66
                  tardanzas_minutos: 30, // 30 min * 0.287 = S/ 8.61
                },
              ],
            });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(db, "getPool").mockReturnValue(mockPool as any);

      const generator = new FormatsGenerator();
      const report = await generator.generateFormato02("IE-001", "2026-11");

      expect(report.formato).toBe("FORMATO_02");
      expect(report.anexo).toBe("ANEXO_04");
      expect(report.plazoRemisionDiasHabiles).toBe(3);
      expect(report.remitidoDentroDePlazo).toBe(true);

      const f = report.filas[0];
      expect(f.docentePin).toBe("D-001");
      expect(f.descuentoInasistenciasSoles).toBeCloseTo(103.33, 1);
      expect(f.descuentoHuelgaSoles).toBeCloseTo(206.66, 1);
      expect(f.descuentoTardanzasSoles).toBeCloseTo(8.61, 1);
      expect(f.totalDescuentoSoles).toBeCloseTo(318.6, 1);
      expect(report.totalDescuentoIeSoles).toBeCloseTo(318.6, 1);
    });

    it("F01-G02: Estado 'sin datos' explícito (RF-12, HU-01)", async () => {
      const mockPool = {
        query: vi.fn().mockImplementation(() => Promise.resolve({ rows: [] })),
      };
      vi.spyOn(db, "getPool").mockReturnValue(mockPool as any);

      const generator = new FormatsGenerator();
      const report = await generator.generateFormato01("IE-999", "2026-11");

      expect(report.esReporteSinDatos).toBe(true);
      expect(report.filas[0].observaciones).toContain("SIN DATOS REPORTADOS EN EL PERIODO (RF-12)");
    });
  });

  describe("ExportService: Exportación CSV con Checksum SHA-256", () => {
    it("genera CSV con BOM UTF-8 y calcula checksum SHA-256 verificado", async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rows: [{ id: 42 }] }),
      };
      vi.spyOn(db, "getPool").mockReturnValue(mockPool as any);

      const mockReport: Formato01Reporte = {
        formato: "FORMATO_01",
        anexo: "ANEXO_03",
        norma: "R.S.G. N° 326-2017-MINEDU",
        leyendaNormativa: "Interpretación propia conforme a la norma, pendiente de validación por especialista",
        dre: "DRE AYACUCHO",
        ugel: "UGEL HUAMANGA",
        ieId: "IE-001",
        ieNombre: "Institución Educativa IE-001",
        periodo: "2026-11",
        fechaRemision: "2026-11-18",
        esReporteSinDatos: false,
        totalDocentes: 1,
        filas: [
          {
            item: 1,
            docentePin: "D-001",
            dni: "40000001",
            apellidosNombres: "Docente D-001",
            cargo: "Profesor de Aula",
            jornadaLaboralHoras: 30,
            diasLaborados: 20,
            inasistenciasJustificadas: 0,
            inasistenciasInjustificadas: 0,
            tardanzasMinutos: 15,
            permisosSinGoceHoras: 0,
            huelgaDias: 0,
            observaciones: "Conforme",
          },
        ],
      };

      const exportService = new ExportService();
      const res = await exportService.exportFormato01ToCsv(mockReport, "DIRECTOR_001");

      expect(res.filename).toBe("Formato_01_Anexo_03_IE-001_2026-11.csv");
      expect(res.csv.startsWith("\uFEFF")).toBe(true); // UTF-8 BOM
      expect(res.recordId).toBe(42);

      // Verificar que el checksum coincide con el hash del contenido
      const calculatedHash = createHash("sha256").update(res.csv, "utf8").digest("hex");
      expect(res.checksumSha256).toBe(calculatedHash);

      // Contiene cabeceras normativas
      expect(res.csv).toContain("FORMATO 01 - ANEXO 03");
      expect(res.csv).toContain("R.S.G. N° 326-2017-MINEDU");
      expect(res.csv).toContain("Interpretación propia conforme a la norma, pendiente de validación por especialista");
    });
  });
});
