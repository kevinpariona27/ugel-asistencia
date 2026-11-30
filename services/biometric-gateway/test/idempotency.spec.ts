import { describe, expect, it, beforeEach, vi } from "vitest";
import { IdempotencyService, type IngestionStore } from "../src/idempotency.service";
import type { AttendanceEventV1 } from "@ugel/contracts";
import { ConsentGateService } from "../src/consent-gate.service";
import { IngestController } from "../src/ingest.controller";
import { PublisherService } from "../src/publisher.service";
import { DeviceRegistryService } from "../src/device-registry.service";

class MemoryIngestionStore implements IngestionStore {
  records = new Map<string, {
    deviceSerial: string;
    userPin: string;
    deviceTimestamp: string;
    receivedAt: Date;
    type: "IN" | "OUT";
    status: "ACCEPTED" | "FOR_REVIEW";
    reviewReason: string | null;
    retransmissionCount: number;
    payload: unknown;
  }>();

  private key(serial: string, pin: string, ts: string): string {
    return `${serial}#${pin}#${new Date(ts).toISOString()}`;
  }

  async find(serial: string, pin: string, ts: string) {
    const r = this.records.get(this.key(serial, pin, ts));
    if (!r) return null;
    return { ...r };
  }

  async insert(record: {
    deviceSerial: string;
    userPin: string;
    deviceTimestamp: string;
    receivedAt: Date;
    type: "IN" | "OUT";
    status: "ACCEPTED" | "FOR_REVIEW";
    reviewReason: string | null;
    retransmissionCount: number;
    payload: unknown;
  }) {
    this.records.set(this.key(record.deviceSerial, record.userPin, record.deviceTimestamp), { ...record });
  }

  async recordDuplicateInWindow(serial: string, pin: string, ts: string) {
    const k = this.key(serial, pin, ts);
    const existing = this.records.get(k);
    if (existing) {
      existing.retransmissionCount++;
    }
  }

  async recordDuplicateOutsideWindow(serial: string, pin: string, ts: string, reason: string) {
    const k = this.key(serial, pin, ts);
    const existing = this.records.get(k);
    if (existing) {
      existing.retransmissionCount++;
      existing.status = "FOR_REVIEW";
      existing.reviewReason = reason;
    }
  }
}

describe("IdempotencyService (I-2)", () => {
  let store: MemoryIngestionStore;
  let service: IdempotencyService;

  beforeEach(() => {
    store = new MemoryIngestionStore();
    service = new IdempotencyService(store, {
      windowHours: 72,
      futureToleranceMinutes: 15,
    });
  });

  it("conserva y publica para revisión una marca si no se puede consultar el consentimiento", async () => {
    vi.stubEnv("CONSENT_SERVICE_TOKEN", "a".repeat(43));
    const lookup = vi.fn().mockRejectedValue(new Error("synthetic directory outage"));
    // The device catalog export is served separately so the consent lookup count stays exact.
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => url.includes("/devices/export")
      ? Promise.resolve(new Response(JSON.stringify([{ serial: "SIM-0001", ieCodigo: "IE-001", estado: "OPERATIVO" }])))
      : lookup(url, init));
    try {
      // SIM-0001 is registered in the catalog for IE-001.
      const registry = new DeviceRegistryService();
      vi.stubEnv("DEVICE_SERVICE_TOKEN", "d".repeat(43));
      await registry.refresh();
      const publisher = new PublisherService();
      const publish = vi.spyOn(publisher, "publishAttendance").mockResolvedValue(undefined);
      const controller = new IngestController(publisher, service, new ConsentGateService(), registry);
      const timestamp = new Date().toISOString();

      expect(await controller.simulate({
        deviceSerial: "SIM-0001",
        ieId: "IE-001",
        marks: [{ userPin: "D-001", type: "IN", deviceTimestamp: timestamp }],
      })).toMatchObject({ accepted: 0, forReview: 1, total: 1 });
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(await store.find("SIM-0001", "D-001", timestamp)).toMatchObject({
        status: "FOR_REVIEW", reviewReason: "consent_required_or_revoked",
      });
      expect(publish).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ status: "FOR_REVIEW", ieId: "IE-001", userPin: "D-001" }),
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("acepta una marcacion nueva en ventana y la persiste como ACCEPTED", async () => {
    const now = new Date("2026-11-18T10:00:00.000Z");
    const result = await service.processMark({
      deviceSerial: "SIM-0001",
      ieId: "IE-001",
      userPin: "D-001",
      type: "IN",
      deviceTimestamp: "2026-11-18T09:55:00.000Z",
    }, now);

    expect(result.action).toBe("ACCEPT");
    expect(result.status).toBe("ACCEPTED");
    expect(result.event).toBeDefined();
    expect(result.event?.status).toBe("ACCEPTED");

    const saved = await store.find("SIM-0001", "D-001", "2026-11-18T09:55:00.000Z");
    expect(saved).not.toBeNull();
    expect(saved?.retransmissionCount).toBe(0);
    expect(saved?.status).toBe("ACCEPTED");
  });

  it("descarta de forma auditable un duplicado recibido dentro de la ventana (72 h)", async () => {
    const t0 = new Date("2026-11-18T10:00:00.000Z");
    const mark = {
      deviceSerial: "SIM-0001",
      ieId: "IE-001",
      userPin: "D-001",
      type: "IN" as const,
      deviceTimestamp: "2026-11-18T09:55:00.000Z",
    };

    // Primera recepcion
    const res1 = await service.processMark(mark, t0);
    expect(res1.action).toBe("ACCEPT");

    // Segunda recepcion a las 2 horas (dentro de las 72 h)
    const t1 = new Date("2026-11-18T12:00:00.000Z");
    const res2 = await service.processMark(mark, t1);

    expect(res2.action).toBe("DISCARD_DUPLICATE_IN_WINDOW");
    expect(res2.event).toBeUndefined(); // no re-emite evento

    const saved = await store.find("SIM-0001", "D-001", mark.deviceTimestamp);
    expect(saved?.retransmissionCount).toBe(1);
    expect(saved?.status).toBe("ACCEPTED");
  });

  it("marca FOR_REVIEW un duplicado recibido fuera de la ventana (> 72 h)", async () => {
    const t0 = new Date("2026-11-18T10:00:00.000Z");
    const mark = {
      deviceSerial: "SIM-0001",
      ieId: "IE-001",
      userPin: "D-001",
      type: "IN" as const,
      deviceTimestamp: "2026-11-18T09:55:00.000Z",
    };

    await service.processMark(mark, t0);

    // Retransmision 5 dias despues (120 h > 72 h)
    const tLate = new Date("2026-11-23T10:00:00.000Z");
    const resLate = await service.processMark(mark, tLate);

    expect(resLate.action).toBe("DUPLICATE_OUTSIDE_WINDOW");
    expect(resLate.status).toBe("FOR_REVIEW");

    const saved = await store.find("SIM-0001", "D-001", mark.deviceTimestamp);
    expect(saved?.retransmissionCount).toBe(1);
    expect(saved?.status).toBe("FOR_REVIEW");
    expect(saved?.reviewReason).toBe("duplicate_outside_window");
  });

  it("marca FOR_REVIEW una marcacion con timestamp adelantado al futuro (clock_drift)", async () => {
    const now = new Date("2026-11-18T10:00:00.000Z");
    // Reloj del dispositivo adelantado por 2 horas (> 15 min de tolerancia)
    const futureMark = {
      deviceSerial: "SIM-0001",
      ieId: "IE-001",
      userPin: "D-001",
      type: "IN" as const,
      deviceTimestamp: "2026-11-18T12:00:00.000Z",
    };

    const res = await service.processMark(futureMark, now);

    expect(res.action).toBe("REVIEW");
    expect(res.status).toBe("FOR_REVIEW");
    expect(res.reviewReason).toBe("clock_drift_future");

    const saved = await store.find("SIM-0001", "D-001", futureMark.deviceTimestamp);
    expect(saved?.status).toBe("FOR_REVIEW");
    expect(saved?.reviewReason).toBe("clock_drift_future");
  });

  it("marca FOR_REVIEW un lote retrasado mas de 72 h (stale_batch)", async () => {
    const now = new Date("2026-11-18T10:00:00.000Z");
    // Marcacion de hace 4 dias (96 h atras > 72 h)
    const staleMark = {
      deviceSerial: "SIM-0001",
      ieId: "IE-001",
      userPin: "D-001",
      type: "IN" as const,
      deviceTimestamp: "2026-11-14T08:00:00.000Z",
    };

    const res = await service.processMark(staleMark, now);

    expect(res.action).toBe("REVIEW");
    expect(res.status).toBe("FOR_REVIEW");
    expect(res.reviewReason).toBe("stale_batch_outside_window");

    const saved = await store.find("SIM-0001", "D-001", staleMark.deviceTimestamp);
    expect(saved?.status).toBe("FOR_REVIEW");
    expect(saved?.reviewReason).toBe("stale_batch_outside_window");
  });
});
