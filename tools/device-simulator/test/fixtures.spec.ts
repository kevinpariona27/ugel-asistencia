import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { FaultInjector } from "../src/fault-injector";

describe("I-6 Golden Fixtures y Simulador a Escala", () => {
  const DISCLAIMER = "CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL";

  it("G-FIX-01: Fixture de paquete crudo ZK MB560-VL contiene etiqueta obligatoria y estructura push", () => {
    const filePath = resolve(__dirname, "fixtures/zk-mb560vl-raw-packet.json");
    const content = readFileSync(filePath, "utf-8");
    const json = JSON.parse(content);

    expect(json._disclaimer).toBe(DISCLAIMER);
    expect(json.protocol).toBe("ZKTeco Push Protocol v2.4.1");
    expect(json.device.model).toBe("MB560-VL");
    expect(json.payloadType).toBe("ATTLOG");
    expect(json.records).toHaveLength(3);

    const first = json.records[0];
    expect(first.userPin).toBe("D-001");
    expect(first.verifyModeName).toContain("Face");
  });

  it("G-FIX-02: Fixture de volcado USB attlog.dat contiene cabecera de disclaimer y formato TSV", () => {
    const filePath = resolve(__dirname, "fixtures/zk-usb-export-attlog.dat");
    const content = readFileSync(filePath, "utf-8");
    const lines = content.trim().split("\n");

    expect(lines[0]).toContain(DISCLAIMER);

    // Filtrar líneas de comentario
    const dataLines = lines.filter((l) => !l.startsWith("#"));
    expect(dataLines.length).toBeGreaterThanOrEqual(3);

    for (const line of dataLines) {
      const parts = line.split("\t");
      expect(parts.length).toBe(6);
      expect(Number(parts[0])).toBeGreaterThan(0); // PIN
      expect(parts[1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/); // Timestamp
    }
  });

  it("G-SIM-01: Genera marcaciones con patrones normativos específicos (puntual, tardanza, salida)", () => {
    const injector = new FaultInjector("normal");
    const now = new Date("2026-11-18T12:00:00Z");

    const punctual = injector.createBatch(1, "IE-001", "SIM-0001", now, "punctual");
    expect(punctual.marks[0].type).toBe("IN");
    expect(punctual.marks[0].deviceTimestamp).toContain("08:05:00");

    const tardy = injector.createBatch(1, "IE-001", "SIM-0001", now, "tardiness");
    expect(tardy.marks[0].type).toBe("IN");
    expect(tardy.marks[0].deviceTimestamp).toContain("08:35:00");

    const out = injector.createBatch(1, "IE-001", "SIM-0001", now, "departure");
    expect(out.marks[0].type).toBe("OUT");
    expect(out.marks[0].deviceTimestamp).toContain("13:02:00");
  });
});
