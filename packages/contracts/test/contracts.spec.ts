import { describe, expect, it } from "vitest";
import {
  EXCHANGE_EVENTS,
  QUEUE_ENGINE_ATTENDANCE,
  ROUTING_ATTENDANCE,
  SCHEMA_VERSION,
  type AttendanceEventV1,
} from "../src/index";

describe("contratos base (walking skeleton)", () => {
  it("define el exchange y routing del evento de asistencia", () => {
    expect(EXCHANGE_EVENTS).toBe("ugel.events");
    expect(ROUTING_ATTENDANCE).toBe("attendance.events");
    expect(QUEUE_ENGINE_ATTENDANCE).toBe("engine.attendance");
  });

  it("AttendanceEventV1 contiene la clave compuesta (serie + PIN + timestamp) — ADR-004", () => {
    const ev: AttendanceEventV1 = {
      eventId: "e1",
      schemaVersion: SCHEMA_VERSION,
      deviceSerial: "SIM-0001",
      userPin: "D-001",
      deviceTimestamp: "2026-11-12T07:05:00.000Z",
      receivedAt: "2026-11-12T07:05:01.000Z",
      type: "IN",
      status: "ACCEPTED",
      ieId: "IE-001",
    };
    // La clave compuesta de idempotencia se deriva de estos tres campos
    expect([ev.deviceSerial, ev.userPin, ev.deviceTimestamp]).toEqual([
      "SIM-0001",
      "D-001",
      "2026-11-12T07:05:00.000Z",
    ]);
  });
});
