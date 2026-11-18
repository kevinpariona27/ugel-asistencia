import { describe, expect, it } from "vitest";
import { consolidateDay } from "../src/consolidation";
import type { Pool } from "pg";

describe("consolidateDay determinism & review filtering (I-2)", () => {
  it("cuenta solo marcaciones ACCEPTED y excluye FOR_REVIEW", async () => {
    let callCount = 0;
    const mockPool = {
      query: async (queryText: string, params: unknown[]) => {
        callCount++;
        if (callCount === 1) {
          expect(queryText).toContain("status = 'ACCEPTED'");
          expect(params[0]).toBe("IE-001");
          expect(params[1]).toBe("IE-001");
          expect(params[2]).toBe("2026-11-18");
          return {
            rows: [{ marcadas: "2", tardanzas: "1", total: "4" }],
          };
        }
        // Segunda query: consolidaciones_diarias versionado
        expect(queryText).toContain("INSERT INTO consolidaciones_diarias");
        return {
          rows: [{ version: "2" }],
        };
      },
    } as unknown as Pool;

    const summary = await consolidateDay(mockPool, "IE-001", "2026-11-18");
    expect(summary.presentes).toBe(2);
    expect(summary.tardanzas).toBe(1);
    expect(summary.faltas).toBe(2);
    expect(summary.total).toBe(4);
    expect(summary.version).toBe(2);
  });
});
