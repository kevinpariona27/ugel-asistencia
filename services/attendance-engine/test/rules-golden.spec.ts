import { describe, expect, it } from "vitest";
import { RulesEngine, type JornadaLaboral } from "../src/rules-engine";

/**
 * Golden Tests normativos — R.S.G. N° 326-2017-MINEDU (I-3).
 * ETIQUETA OBLIGATORIA (ajuste 3 de la Fase 4):
 * "Interpretación propia conforme a la norma, pendiente de validación por especialista".
 */
describe("Golden Tests: Reglas de Asistencia R.S.G. 326-2017-MINEDU", () => {
  const rulesEngine = new RulesEngine();
  const jornadaPrimaria: JornadaLaboral = {
    ieId: "IE-001",
    nivel: "PRIMARIA",
    turno: "MANANA",
    horaIngreso: "08:00:00",
    horaSalida: "13:00:00",
    toleranciaMinutos: 15,
    toleranciaMaxMinutos: 60,
    horasJornadaDiaria: 6,
  };

  it("G-01: Marcacion dentro de la tolerancia de 15 min es clasificada como PUNTUAL", () => {
    // Ingreso a las 08:10 (10 min tras el inicio, dentro de tolerancia de 15 min)
    const result = rulesEngine.evaluateAttendance("2026-11-18T08:10:00.000Z", jornadaPrimaria);

    expect(result.tipo).toBe("PUNTUAL");
    expect(result.minutosTardanza).toBe(0);
    expect(result.reglaAplicada).toBe("RSG-326-ART-PUNTUALIDAD");
    expect(result.estado).toBe("RESUELTA");
  });

  it("G-02: Marcacion entre 16 y 60 min genera TARDANZA con minutos acumulados exactos", () => {
    // Ingreso a las 08:35 (35 min tras las 08:00)
    const result = rulesEngine.evaluateAttendance("2026-11-18T08:35:00.000Z", jornadaPrimaria);

    expect(result.tipo).toBe("TARDANZA");
    expect(result.minutosTardanza).toBe(35);
    expect(result.reglaAplicada).toBe("RSG-326-ART-TARDANZA");
    expect(result.estado).toBe("RESUELTA");
  });

  it("G-03: Ingreso que excede la tolerancia maxima (>60 min) se considera FALTA_INJUSTIFICADA", () => {
    // Ingreso a las 09:15 (75 min tras las 08:00 > 60 min limite)
    const result = rulesEngine.evaluateAttendance("2026-11-18T09:15:00.000Z", jornadaPrimaria);

    expect(result.tipo).toBe("FALTA_INJUSTIFICADA");
    expect(result.minutosTardanza).toBe(0);
    expect(result.reglaAplicada).toBe("RSG-326-ART-TARDANZA-EXCESIVA");
    expect(result.estado).toBe("PENDIENTE");
  });

  it("G-04: Omision total de marcacion sin sustento se clasifica como FALTA_INJUSTIFICADA", () => {
    const result = rulesEngine.evaluateAttendance(null, jornadaPrimaria);

    expect(result.tipo).toBe("FALTA_INJUSTIFICADA");
    expect(result.minutosTardanza).toBe(0);
    expect(result.reglaAplicada).toBe("RSG-326-ART-INASISTENCIA");
    expect(result.estado).toBe("PENDIENTE");
  });

  it("G-05: Permiso formal con goce de remuneraciones no genera falta ni descuento", () => {
    const permiso = {
      tipo: "PERMISO_CON_GOCE" as const,
      estado: "APROBADO" as const,
      motivo: "Cita medica comprobada Essalud",
    };
    const result = rulesEngine.evaluateAttendance(null, jornadaPrimaria, permiso);

    expect(result.tipo).toBe("PERMISO_CON_GOCE");
    expect(result.minutosTardanza).toBe(0);
    expect(result.reglaAplicada).toBe("RSG-326-ART-PERMISO-CON-GOCE");
    expect(result.estado).toBe("RESUELTA");
  });

  it("G-06: Permiso sin goce se clasifica como PERMISO_SIN_GOCE para liquidacion", () => {
    const permiso = {
      tipo: "PERMISO_SIN_GOCE" as const,
      estado: "APROBADO" as const,
      motivo: "Asuntos particulares",
      horasDescuento: 3,
    };
    const result = rulesEngine.evaluateAttendance(null, jornadaPrimaria, permiso);

    expect(result.tipo).toBe("PERMISO_SIN_GOCE");
    expect(result.reglaAplicada).toBe("RSG-326-ART-PERMISO-SIN-GOCE");
    expect(result.estado).toBe("RESUELTA");
  });

  it("G-07: Inasistencia por HUELGA se clasifica de forma diferenciada (RF-10, Anexo 04)", () => {
    const huelga = {
      tipo: "HUELGA" as const,
      estado: "APROBADO" as const,
      motivo: "Paro nacional de educacion",
    };
    const result = rulesEngine.evaluateAttendance(null, jornadaPrimaria, huelga);

    expect(result.tipo).toBe("HUELGA");
    expect(result.reglaAplicada).toBe("RSG-326-ANEXO-04-HUELGA");
    expect(result.estado).toBe("RESUELTA");
  });

  it("G-08: Omision justificada formalmente en 24h pasa a estado JUSTIFICADA (RF-08, HU-14)", () => {
    const justificacion = {
      tipo: "JUSTIFICACION_OMISION" as const,
      estado: "APROBADO" as const,
      motivo: "Fallo temporal de lector biometrico en puerta",
    };
    const result = rulesEngine.evaluateAttendance(null, jornadaPrimaria, justificacion);

    expect(result.tipo).toBe("PUNTUAL");
    expect(result.reglaAplicada).toBe("RSG-326-ART-JUSTIFICACION-24H");
    expect(result.estado).toBe("JUSTIFICADA");
  });

  it("G-09: Feriado nacional o regional no genera inasistencia", () => {
    const result = rulesEngine.evaluateAttendance(null, jornadaPrimaria, null, true);

    expect(result.tipo).toBe("FERIADO");
    expect(result.minutosTardanza).toBe(0);
    expect(result.reglaAplicada).toBe("RSG-326-CALENDARIO-FERIADO");
    expect(result.estado).toBe("RESUELTA");
  });
});
