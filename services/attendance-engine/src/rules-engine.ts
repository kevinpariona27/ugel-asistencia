/**
 * Motor de reglas de asistencia y clasificación de incidencias (I-3).
 * CONFORME A R.S.G. N° 326-2017-MINEDU.
 * "Interpretación propia conforme a la norma, pendiente de validación por especialista" (ajuste 3 de la Fase 4).
 */

export interface JornadaLaboral {
  ieId: string;
  nivel: string;
  turno: string;
  horaIngreso: string; // "HH:MM:SS"
  horaSalida: string;  // "HH:MM:SS"
  toleranciaMinutos: number;
  toleranciaMaxMinutos: number;
  horasJornadaDiaria: number;
}

export interface EvaluatedIncidence {
  tipo: "PUNTUAL" | "TARDANZA" | "FALTA_INJUSTIFICADA" | "PERMISO_CON_GOCE" | "PERMISO_SIN_GOCE" | "LICENCIA" | "HUELGA" | "FERIADO";
  minutosTardanza: number;
  reglaAplicada: string;
  estado: "PENDIENTE" | "JUSTIFICADA" | "RESUELTA";
  observacion?: string;
}

export interface PermisoContext {
  tipo: "PERMISO_CON_GOCE" | "PERMISO_SIN_GOCE" | "JUSTIFICACION_OMISION" | "LICENCIA" | "HUELGA";
  estado: "PENDIENTE" | "APROBADO" | "RECHAZADO";
  motivo: string;
  horasDescuento?: number;
}

export class RulesEngine {
  /**
   * Evalúa la asistencia diaria de un docente contra su jornada y normativa R.S.G. 326-2017.
   */
  evaluateAttendance(
    inTimestamp: string | null,
    jornada: JornadaLaboral,
    permiso?: PermisoContext | null,
    isFeriado = false,
  ): EvaluatedIncidence {
    if (isFeriado) {
      return {
        tipo: "FERIADO",
        minutosTardanza: 0,
        reglaAplicada: "RSG-326-CALENDARIO-FERIADO",
        estado: "RESUELTA",
        observacion: "Feriado o día no laborable según calendarización",
      };
    }

    // Permisos y justificaciones formales aprobados
    if (permiso && permiso.estado === "APROBADO") {
      if (permiso.tipo === "HUELGA") {
        return {
          tipo: "HUELGA",
          minutosTardanza: 0,
          reglaAplicada: "RSG-326-ANEXO-04-HUELGA",
          estado: "RESUELTA",
          observacion: "Paralización / huelga docente registrada de forma diferenciada",
        };
      }
      if (permiso.tipo === "PERMISO_CON_GOCE" || permiso.tipo === "LICENCIA") {
        return {
          tipo: permiso.tipo === "LICENCIA" ? "LICENCIA" : "PERMISO_CON_GOCE",
          minutosTardanza: 0,
          reglaAplicada: "RSG-326-ART-PERMISO-CON-GOCE",
          estado: "RESUELTA",
          observacion: permiso.motivo,
        };
      }
      if (permiso.tipo === "PERMISO_SIN_GOCE") {
        return {
          tipo: "PERMISO_SIN_GOCE",
          minutosTardanza: 0,
          reglaAplicada: "RSG-326-ART-PERMISO-SIN-GOCE",
          estado: "RESUELTA",
          observacion: permiso.motivo,
        };
      }
      if (permiso.tipo === "JUSTIFICACION_OMISION") {
        return {
          tipo: "PUNTUAL",
          minutosTardanza: 0,
          reglaAplicada: "RSG-326-ART-JUSTIFICACION-24H",
          estado: "JUSTIFICADA",
          observacion: `Omisión justificada formalmente en plazo de 24h: ${permiso.motivo}`,
        };
      }
    }

    if (!inTimestamp) {
      return {
        tipo: "FALTA_INJUSTIFICADA",
        minutosTardanza: 0,
        reglaAplicada: "RSG-326-ART-INASISTENCIA",
        estado: "PENDIENTE",
        observacion: "Omisión de marcación de ingreso sin permiso ni justificación",
      };
    }

    // Cálculo horario
    const markDate = new Date(inTimestamp);
    const markMinutes = markDate.getUTCHours() * 60 + markDate.getUTCMinutes();

    const [jH, jM] = jornada.horaIngreso.split(":").map(Number);
    const scheduledMinutes = jH * 60 + jM;
    const diff = markMinutes - scheduledMinutes;

    if (diff <= jornada.toleranciaMinutos) {
      return {
        tipo: "PUNTUAL",
        minutosTardanza: 0,
        reglaAplicada: "RSG-326-ART-PUNTUALIDAD",
        estado: "RESUELTA",
        observacion: diff > 0 ? `Ingreso dentro de tolerancia (${diff} min)` : "Ingreso puntual",
      };
    }

    if (diff <= jornada.toleranciaMaxMinutos) {
      return {
        tipo: "TARDANZA",
        minutosTardanza: diff,
        reglaAplicada: "RSG-326-ART-TARDANZA",
        estado: "RESUELTA",
        observacion: `Tardanza injustificada de ${diff} minutos`,
      };
    }

    return {
      tipo: "FALTA_INJUSTIFICADA",
      minutosTardanza: 0,
      reglaAplicada: "RSG-326-ART-TARDANZA-EXCESIVA",
      estado: "PENDIENTE",
      observacion: `Ingreso tardío excedió tolerancia máxima permitida (${diff} min > ${jornada.toleranciaMaxMinutos} min)`,
    };
  }
}
