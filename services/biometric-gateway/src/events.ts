import { randomUUID } from "node:crypto";
import { SCHEMA_VERSION, type AttendanceEventV1 } from "@ugel/contracts";

export interface SimulateBatchDto {
  deviceSerial: string;
  ieId: string;
  marks: Array<{ userPin: string; type: "IN" | "OUT"; deviceTimestamp: string }>;
}

export interface IngestSummary {
  accepted: number;
  duplicatesInWindow: number;
  duplicatesOutsideWindow: number;
  forReview: number;
  quarantined: number;
  rejected: number;
  total: number;
  note: string;
}

/**
 * Construye AttendanceEvent v1 por cada marcacion del lote (fuente: contratos-eventos.md).
 * I-2: complementado por IdempotencyService para clasificacion ACCEPTED vs FOR_REVIEW.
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
