/**
 * Contratos compartidos del sistema UGEL Asistencia.
 * Fuente unica de verdad: diseño-de-software/contratos-eventos.md (repo de especificacion).
 * Regla (ADR-014): los servicios NO redefinen estos esquemas.
 */

export const EXCHANGE_EVENTS = "ugel.events";
export const EXCHANGE_DLX = "ugel.dlx";

export const ROUTING_ATTENDANCE = "attendance.events";
export const ROUTING_CONSOLIDATED = "attendance.consolidated";
export const ROUTING_INCIDENCE = "attendance.incidence";
export const ROUTING_MASTER = "master.data";
export const ROUTING_ALERTS = "alerts.*";
export const ROUTING_ALERT_OPERATIONAL = "alerts.operational";

export const QUEUE_ENGINE_ATTENDANCE = "engine.attendance";
export const QUEUE_ENGINE_MASTER = "engine.master_replica";
export const QUEUE_GATEWAY_MASTER = "gateway.master_replica";
export const QUEUE_REPORTING_CONSOLIDATED = "reporting.consolidated";
export const QUEUE_NOTIF_EVENTS = "notif.events";

/** AttendanceEvent v1 — payload conforme a AsyncAPI (contratos-eventos.md) */
export interface AttendanceEventV1 {
  eventId: string;
  schemaVersion: 1;
  deviceSerial: string;
  userPin: string;
  deviceTimestamp: string;
  receivedAt: string;
  type: "IN" | "OUT";
  status: "ACCEPTED" | "FOR_REVIEW";
  ieId: string;
  traceparent?: string;
}

/** AttendanceConsolidated v1 */
export interface AttendanceConsolidatedV1 {
  eventId: string;
  schemaVersion: 1;
  ieId: string;
  date: string;
  docentesPresentes: number;
  docentesTardanza: number;
  docentesFalta: number;
  totalDocentes: number;
}

/** IncidenceRecorded v1 */
export interface IncidenceRecordedV1 {
  eventId: string;
  schemaVersion: 1;
  incidenceId: number;
  ieId: string;
  docentePin: string;
  date: string;
  type: string;
  minutosTardanza: number;
  rule: string;
  status: string;
}

/** MasterDataChanged v1 */
export interface MasterDataChangedV1 {
  eventId: string;
  schemaVersion: 1;
  entity: "II_EE" | "DOCENTE" | "ASIGNACION" | "JORNADA" | "FERIADO" | "DISPOSITIVO";
  ieId: string | null;
  version: string;
  operation: "UPSERT" | "DELETE";
}

/** OperationalAlert v1 (I-7, ADR-008, Esc-07) */
export interface OperationalAlertV1 {
  eventId: string;
  schemaVersion: 1;
  tipo: "ReplicaStale" | "LinkCut" | "ServiceDown" | "DLQMessage" | "CriticalIncidence" | string;
  severidad: "INFO" | "WARNING" | "CRITICAL";
  origen: string;
  mensaje: string;
  metadata?: Record<string, unknown>;
  timestamp: string;
}

export const SCHEMA_VERSION = 1 as const;
export { readActor, readOperationalActor, type Actor, type OperationalActor, type Role } from "./operational-actor";
export { authorize, type AuthorizationResult, type Resource } from "./rbac";

/** Header carrying a dedicated service token on internal service-to-service HTTP calls. */
export const SERVICE_TOKEN_HEADER = "x-service-token";

/** Minimum length accepted for JWT_SECRET and the dedicated service tokens. */
export const MIN_SECRET_LENGTH = 32;

/**
 * Reads a connection URL (RABBITMQ_URL, DATABASE_URL) and fails when it is missing or empty.
 * There is intentionally no fallback value: a missing URL must stop the service.
 */
export function readRequiredUrl(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

/**
 * Reads a secret from the environment and fails when it is missing or too short.
 * There is intentionally no fallback value: a missing secret must stop the service.
 */
export function readRequiredSecret(name: string, minLength = MIN_SECRET_LENGTH): string {
  const value = process.env[name];
  if (!value || value.length < minLength) {
    throw new Error(`${name} must be set to at least ${minLength} characters`);
  }
  return value;
}
export {
  ACCESS_AUDIT_BATCH_MAX, ACCESS_AUDIT_BATCH_MS, ACCESS_AUDIT_INSERT, ACCESS_AUDIT_QUEUE_MAX,
  buildAccessAudit, enqueueAccessAudit, flushAccessAudits, recordAccessAudit,
  type AccessAuditDb, type AccessAuditRequest, type AccessAuditRow,
} from "./access-audit";
