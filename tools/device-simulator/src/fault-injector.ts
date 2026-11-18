/**
 * CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL (criterio de la Fase 4).
 * Inyectores de fallo y orquestador a escala (93 dispositivos) para validacion de robustez (ADR-004, Esc-01, Esc-02, Esc-09, Esc-10).
 */

export interface SimulatedMark {
  userPin: string;
  type: "IN" | "OUT";
  deviceTimestamp: string;
}

export interface SimulatedBatch {
  deviceSerial: string;
  ieId: string;
  marks: SimulatedMark[];
}

export type FaultMode = "normal" | "link_cut" | "duplicates_in_window" | "clock_drift" | "stale_batch";

export type MarkPattern = "punctual" | "tardiness" | "departure" | "realistic";

export interface BurstMetrics {
  totalSent: number;
  accepted: number;
  forReview: number;
  errors: number;
  latenciesMs: {
    min: number;
    max: number;
    avg: number;
    p50: number;
    p90: number;
    p95: number;
  };
  p95Passed: boolean;
}

export class FaultInjector {
  private linkCutActive = false;
  private localBuffer: SimulatedBatch[] = [];

  constructor(
    public readonly mode: FaultMode = "normal",
    private readonly clockDriftMinutes = 120,
    private readonly staleHours = 96,
  ) {}

  /** Genera una marcacion sintetica aplicando las reglas del modo de fallo activo. */
  createBatch(
    deviceN: number,
    ieId: string,
    serial: string,
    now = new Date(),
    pattern: MarkPattern = "realistic",
  ): SimulatedBatch {
    let timestamp = new Date(now);

    if (this.mode === "clock_drift") {
      timestamp = new Date(now.getTime() + this.clockDriftMinutes * 60 * 1000);
    } else if (this.mode === "stale_batch") {
      timestamp = new Date(now.getTime() - this.staleHours * 3600 * 1000);
    } else if (pattern === "punctual") {
      // 08:05:00 UTC (dentro de tolerancia de 15 min)
      timestamp.setUTCHours(8, 5, 0, 0);
    } else if (pattern === "tardiness") {
      // 08:35:00 UTC (35 min tras ingreso -> tardanza)
      timestamp.setUTCHours(8, 35, 0, 0);
    } else if (pattern === "departure") {
      // 13:02:00 UTC (salida)
      timestamp.setUTCHours(13, 2, 0, 0);
    }

    const base = (deviceN - 1) * 4;
    const pinIdx = base + (Math.floor(Math.random() * 4) + 1);

    const mark: SimulatedMark = {
      userPin: `D-${String(pinIdx).padStart(3, "0")}`,
      type: pattern === "departure" ? "OUT" : "IN",
      deviceTimestamp: timestamp.toISOString(),
    };

    return {
      deviceSerial: serial,
      ieId,
      marks: [mark],
    };
  }

  /** Simula corte de enlace (link_cut) */
  setLinkCut(active: boolean): void {
    this.linkCutActive = active;
  }

  isLinkCut(): boolean {
    return this.linkCutActive;
  }

  /** Agrega lote al buffer local cuando el enlace esta caido (Esc-01/Esc-09) */
  bufferLocally(batch: SimulatedBatch): void {
    this.localBuffer.push(batch);
  }

  getBufferSize(): number {
    return this.localBuffer.length;
  }

  /** Drena y vacia el buffer local al restablecerse la conexion (perdida cero) */
  drainBuffer(): SimulatedBatch[] {
    const drained = [...this.localBuffer];
    this.localBuffer = [];
    return drained;
  }

  /** Genera un lote de duplicados con exactamente la misma clave compuesta */
  createDuplicateBatch(originalBatch: SimulatedBatch): SimulatedBatch {
    return {
      deviceSerial: originalBatch.deviceSerial,
      ieId: originalBatch.ieId,
      marks: originalBatch.marks.map((m) => ({ ...m })),
    };
  }

  /**
   * Ejecuta una ráfaga a escala de 93 dispositivos biométricos simultáneos (Esc-02).
   * Mide latencias individuales, calcula percentiles (p50, p90, p95) y valida que p95 < 1 s.
   */
  async simulateScaleBurst(
    gatewayUrl: string,
    devicesCount = 93,
    pattern: MarkPattern = "realistic",
  ): Promise<BurstMetrics> {
    const promises: Promise<{ ok: boolean; latencyMs: number; accepted: number; forReview: number }>[] = [];

    for (let n = 1; n <= devicesCount; n++) {
      const serial = `SIM-${String(n).padStart(4, "0")}`;
      const ieId = `IE-${String(n).padStart(3, "0")}`;
      const batch = this.createBatch(n, ieId, serial, new Date(), pattern);

      const p = (async () => {
        const start = Date.now();
        try {
          const res = await fetch(`${gatewayUrl}/api/v1/ingest/simulate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(batch),
          });
          const latencyMs = Date.now() - start;
          if (!res.ok) {
            return { ok: false, latencyMs, accepted: 0, forReview: 0 };
          }
          const json = (await res.json()) as { accepted?: number; forReview?: number };
          return {
            ok: true,
            latencyMs,
            accepted: json.accepted ?? 0,
            forReview: json.forReview ?? 0,
          };
        } catch {
          return { ok: false, latencyMs: Date.now() - start, accepted: 0, forReview: 0 };
        }
      })();

      promises.push(p);
    }

    const results = await Promise.all(promises);
    const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);

    let totalAccepted = 0;
    let totalForReview = 0;
    let errors = 0;

    for (const r of results) {
      if (!r.ok) errors++;
      totalAccepted += r.accepted;
      totalForReview += r.forReview;
    }

    const min = latencies[0] ?? 0;
    const max = latencies[latencies.length - 1] ?? 0;
    const avg = Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(1));
    const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
    const p90 = latencies[Math.floor(latencies.length * 0.9)] ?? 0;
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;

    return {
      totalSent: devicesCount,
      accepted: totalAccepted,
      forReview: totalForReview,
      errors,
      latenciesMs: { min, max, avg, p50, p90, p95 },
      p95Passed: p95 < 1000,
    };
  }
}
