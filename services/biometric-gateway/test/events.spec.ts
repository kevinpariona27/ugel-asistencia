import { describe, expect, it } from "vitest";
import { buildEvents } from "../src/events";

describe("buildEvents (skeleton I-1)", () => {
  it("construye un AttendanceEvent v1 por marcacion con la clave compuesta", () => {
    const events = buildEvents({
      deviceSerial: "SIM-0001",
      ieId: "IE-001",
      marks: [{ userPin: "D-001", type: "IN", deviceTimestamp: "2026-11-12T07:05:00.000Z" }],
    });
    expect(events).toHaveLength(1);
    expect(events[0].schemaVersion).toBe(1);
    expect(events[0].deviceSerial).toBe("SIM-0001");
    expect(events[0].userPin).toBe("D-001");
    expect(events[0].status).toBe("ACCEPTED");
    expect(events[0].eventId).toBeTruthy();
  });

  it("lote vacio produce cero eventos", () => {
    expect(buildEvents({ deviceSerial: "S", ieId: "IE-001", marks: [] })).toHaveLength(0);
  });
});
