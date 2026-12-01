import { describe, expect, it, vi } from "vitest";
import { ROUTING_INCIDENCE } from "@ugel/contracts";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({ getPool: () => ({ query }) }));

import { ProjectionService } from "../src/projection.service";

describe("projection of a Personal decision (specs/003 SR-4)", () => {
  it("overwrites the teacher's day with JUSTIFICADA, which Formato 01 counts as a justified absence", async () => {
    query.mockReset().mockResolvedValue({ rows: [] });
    const cache = { invalidateGranular: vi.fn() };
    const service = new ProjectionService(cache as any);
    const channel = { ack: vi.fn(), nack: vi.fn() };
    (service as any).channel = channel;
    const event = {
      eventId: "IE-001-2026-11-19-D-001-JUSTIFICADA-1", schemaVersion: 1, incidenceId: 11, ieId: "IE-001", docentePin: "D-001",
      date: "2026-11-19", type: "JUSTIFICADA", minutosTardanza: 0, rule: "JUSTIFICACION_APROBADA", status: "JUSTIFICADA",
    };
    await (service as any).handle({ fields: { routingKey: ROUTING_INCIDENCE }, content: Buffer.from(JSON.stringify(event)) });

    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO proy_asistencia_docente[\s\S]*ON CONFLICT \(ie_id, fecha, docente_pin\) DO UPDATE[\s\S]*SET estado = EXCLUDED\.estado/);
    expect(params).toEqual(["IE-001", "2026-11-19", "D-001", "JUSTIFICADA", 0, "JUSTIFICACION_APROBADA"]);
    expect(cache.invalidateGranular).toHaveBeenCalledWith("IE-001", "2026-11-19");
    expect(channel.ack).toHaveBeenCalledOnce();

    // Formato 01 reads JUSTIFICADA into the justified-absence column, not the unjustified one.
    const { readFileSync } = await import("node:fs");
    const generator = readFileSync(new URL("../src/format-generator.ts", import.meta.url), "utf8");
    expect(generator).toMatch(/estado = 'JUSTIFICADA' THEN 1 END\) as inasistencias_justificadas/);
  });
});
