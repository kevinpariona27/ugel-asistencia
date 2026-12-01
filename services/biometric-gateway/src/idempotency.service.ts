import { randomUUID } from "node:crypto";
import { Injectable, Inject, Optional } from "@nestjs/common";
import { SCHEMA_VERSION, type AttendanceEventV1 } from "@ugel/contracts";

export interface StoredRawRecord {
  deviceSerial: string;
  userPin: string;
  deviceTimestamp: string;
  receivedAt: Date;
  type: "IN" | "OUT";
  status: "ACCEPTED" | "FOR_REVIEW";
  reviewReason: string | null;
  retransmissionCount: number;
  payload: unknown;
}

export interface IngestionStore {
  find(serial: string, pin: string, ts: string): Promise<StoredRawRecord | null>;
  insert(record: StoredRawRecord): Promise<void>;
  recordDuplicateInWindow(serial: string, pin: string, ts: string): Promise<void>;
  recordDuplicateOutsideWindow(serial: string, pin: string, ts: string, reason: string): Promise<void>;
}

export interface IdempotencyConfig {
  windowHours: number;
  futureToleranceMinutes: number;
}

export interface MarkInput {
  deviceSerial: string;
  ieId: string;
  userPin: string;
  type: "IN" | "OUT";
  deviceTimestamp: string;
  traceparent?: string;
  rawPayload?: unknown;
  consentGranted?: boolean;
  /** Why consent was not granted (e.g. consent_unavailable); defaults to consent_required_or_revoked. */
  consentReason?: string;
}

export interface ProcessMarkResult {
  action: "ACCEPT" | "REVIEW" | "DISCARD_DUPLICATE_IN_WINDOW" | "DUPLICATE_OUTSIDE_WINDOW";
  status?: "ACCEPTED" | "FOR_REVIEW";
  reviewReason?: string;
  event?: AttendanceEventV1;
  retransmissionCount?: number;
}

export const INGESTION_STORE = "INGESTION_STORE";

@Injectable()
export class IdempotencyService {
  private readonly config: IdempotencyConfig;

  constructor(
    @Inject(INGESTION_STORE) private readonly store: IngestionStore,
    @Optional() config?: Partial<IdempotencyConfig>,
  ) {
    this.config = {
      windowHours: Number(process.env.INGEST_WINDOW_HOURS ?? config?.windowHours ?? 72),
      futureToleranceMinutes: Number(process.env.FUTURE_TOLERANCE_MINUTES ?? config?.futureToleranceMinutes ?? 15),
    };
  }

  async processMark(mark: MarkInput, now = new Date()): Promise<ProcessMarkResult> {
    const existing = await this.store.find(mark.deviceSerial, mark.userPin, mark.deviceTimestamp);

    if (existing) {
      const elapsedHours = (now.getTime() - new Date(existing.receivedAt).getTime()) / (3600 * 1000);
      if (elapsedHours <= this.config.windowHours) {
        await this.store.recordDuplicateInWindow(mark.deviceSerial, mark.userPin, mark.deviceTimestamp);
        return {
          action: "DISCARD_DUPLICATE_IN_WINDOW",
          status: existing.status,
          retransmissionCount: existing.retransmissionCount + 1,
        };
      } else {
        const reason = "duplicate_outside_window";
        await this.store.recordDuplicateOutsideWindow(mark.deviceSerial, mark.userPin, mark.deviceTimestamp, reason);
        return {
          action: "DUPLICATE_OUTSIDE_WINDOW",
          status: "FOR_REVIEW",
          reviewReason: reason,
          retransmissionCount: existing.retransmissionCount + 1,
        };
      }
    }

    const devTime = new Date(mark.deviceTimestamp).getTime();
    const nowTime = now.getTime();
    const futureLimit = nowTime + this.config.futureToleranceMinutes * 60 * 1000;
    const staleLimit = nowTime - this.config.windowHours * 3600 * 1000;

    let status: "ACCEPTED" | "FOR_REVIEW" = "ACCEPTED";
    let reviewReason: string | null = null;

    if (mark.consentGranted === false) {
      status = "FOR_REVIEW";
      reviewReason = mark.consentReason ?? "consent_required_or_revoked";
    } else if (devTime > futureLimit) {
      status = "FOR_REVIEW";
      reviewReason = "clock_drift_future";
    } else if (devTime < staleLimit) {
      status = "FOR_REVIEW";
      reviewReason = "stale_batch_outside_window";
    }

    const event: AttendanceEventV1 = {
      eventId: randomUUID(),
      schemaVersion: 1 as typeof SCHEMA_VERSION,
      deviceSerial: mark.deviceSerial,
      userPin: mark.userPin,
      deviceTimestamp: mark.deviceTimestamp,
      receivedAt: now.toISOString(),
      type: mark.type,
      status,
      ieId: mark.ieId,
      ...(mark.traceparent ? { traceparent: mark.traceparent } : {}),
    };

    await this.store.insert({
      deviceSerial: mark.deviceSerial,
      userPin: mark.userPin,
      deviceTimestamp: mark.deviceTimestamp,
      receivedAt: now,
      type: mark.type,
      status,
      reviewReason,
      retransmissionCount: 0,
      payload: mark.rawPayload ?? mark,
    });

    if (status === "ACCEPTED") {
      return { action: "ACCEPT", status, event };
    } else {
      return { action: "REVIEW", status, reviewReason: reviewReason!, event };
    }
  }
}
