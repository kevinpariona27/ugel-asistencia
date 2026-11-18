/**
 * CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL (criterio de la Fase 4).
 * Inyectores de fallo para validacion de robustez y resiliencia (ADR-004, Esc-01, Esc-09, Esc-10).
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

export class FaultInjector {
  private linkCutActive = false;
  private localBuffer: SimulatedBatch[] = [];

  constructor(
    public readonly mode: FaultMode = "normal",
    private readonly clockDriftMinutes = 120,
    private readonly staleHours = 96,
  ) {}

  /** Genera una marcacion sintetica aplicando las reglas del modo de fallo activo. */
  createBatch(deviceN: number, ieId: string, serial: string, now = new Date()): SimulatedBatch {
    let timestamp = now;

    if (this.mode === "clock_drift") {
      timestamp = new Date(now.getTime() + this.clockDriftMinutes * 60 * 1000);
    } else if (this.mode === "stale_batch") {
      timestamp = new Date(now.getTime() - this.staleHours * 3600 * 1000);
    }

    const base = (deviceN - 1) * 4;
    const pinIdx = base + (Math.floor(Math.random() * 4) + 1);

    const mark: SimulatedMark = {
      userPin: `D-${String(pinIdx).padStart(3, "0")}`,
      type: "IN",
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
}
