import { randomUUID } from "node:crypto";
import { SCHEMA_VERSION, type AttendanceEventV1 } from "@ugel/contracts";

export interface SimulateBatchDto {
  deviceSerial: string;
  ieId: string;
  marks: Array<{ userPin: string; type: "IN" | "OUT"; deviceTimestamp: string }>;
}

export interface IngestSummary {
  accepted: number;
  rejected: number;
  note: string;
}

/**
 * Construye AttendanceEvent v1 por cada marcacion del lote (fuente: contratos-eventos.md).
 * Skeleton I-1: status siempre ACCEPTED; la logica de ventana/FOR_REVIEW llega con I-2 (ADR-004).
 * FALTA INTENCIONAL DEL SKELETON (documentada): idempotencia, trama cruda, cuarentena.
 */
export function buildEvents(batch: SimulateBatchDto): AttendanceEventV1[] {
  const receivedAt = new Date().toISOString();
  return (batch.marks ?? []).map((mark) => ({
    eventId: randomUUID(),
    schemaVersion: 1 as typeof SCHEMA_VERSION,
    deviceSerial: batch.deviceSerial,
    userPin: mark.userPin,
    deviceTimestamp: mark.deviceTimestamp,
    receivedAt,
    type: mark.type,
    status: "ACCEPTED",
    ieId: batch.ieId,
  }));
}
