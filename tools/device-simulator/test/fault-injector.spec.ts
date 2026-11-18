import { describe, expect, it } from "vitest";
import { FaultInjector } from "../src/fault-injector";

describe("FaultInjector (I-2)", () => {
  it("modo clock_drift adelanta el timestamp segun los minutos configurados", () => {
    const injector = new FaultInjector("clock_drift", 120);
    const now = new Date("2026-11-18T10:00:00.000Z");
    const batch = injector.createBatch(1, "IE-001", "SIM-0001", now);

    const markTime = new Date(batch.marks[0].deviceTimestamp).getTime();
    const expectedTime = new Date("2026-11-18T12:00:00.000Z").getTime();
    expect(markTime).toBe(expectedTime);
  });

  it("modo stale_batch retrasa el timestamp mas alla de 72 h", () => {
    const injector = new FaultInjector("stale_batch", 0, 96);
    const now = new Date("2026-11-18T10:00:00.000Z");
    const batch = injector.createBatch(1, "IE-001", "SIM-0001", now);

    const markTime = new Date(batch.marks[0].deviceTimestamp).getTime();
    const expectedTime = new Date("2026-11-14T10:00:00.000Z").getTime();
    expect(markTime).toBe(expectedTime);
  });

  it("modo link_cut bufea localmente y drena todo sin perdida al reconectar (Esc-01/Esc-09)", () => {
    const injector = new FaultInjector("link_cut");
    injector.setLinkCut(true);

    const b1 = injector.createBatch(1, "IE-001", "SIM-0001");
    const b2 = injector.createBatch(1, "IE-001", "SIM-0001");

    injector.bufferLocally(b1);
    injector.bufferLocally(b2);

    expect(injector.getBufferSize()).toBe(2);

    // Reconexion
    injector.setLinkCut(false);
    const drained = injector.drainBuffer();

    expect(drained).toHaveLength(2);
    expect(injector.getBufferSize()).toBe(0);
  });

  it("crea lotes duplicados con claves compuestas identicas", () => {
    const injector = new FaultInjector("duplicates_in_window");
    const original = injector.createBatch(1, "IE-001", "SIM-0001");
    const duplicate = injector.createDuplicateBatch(original);

    expect(duplicate.deviceSerial).toBe(original.deviceSerial);
    expect(duplicate.marks[0].userPin).toBe(original.marks[0].userPin);
    expect(duplicate.marks[0].deviceTimestamp).toBe(original.marks[0].deviceTimestamp);
  });
});
