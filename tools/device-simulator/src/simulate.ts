import { FaultInjector, type FaultMode } from "./fault-injector";

/**
 * DeviceSimulator — walking skeleton ampliado para I-2.
 * CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL (criterio de la Fase 4).
 * Incluye inyectores de fallo: link_cut, duplicates_in_window, clock_drift, stale_batch.
 */
const GATEWAY_URL = process.env.GATEWAY_URL ?? "http://biometric-gateway:3001";
const SIM_DEVICES = Number(process.env.SIM_DEVICES ?? 5);
const INTERVAL_MS = Number(process.env.SIM_INTERVAL_MS ?? 3000);
const FAULT_MODE = (process.env.SIM_FAULT_MODE ?? "normal") as FaultMode;

const injector = new FaultInjector(FAULT_MODE);

function ieForDevice(n: number): string {
  return `IE-${String(n).padStart(3, "0")}`;
}

function serialForDevice(n: number): string {
  return `SIM-${String(n).padStart(4, "0")}`;
}

async function sendBatch(batch: unknown): Promise<{ accepted: number; duplicatesInWindow?: number; forReview?: number } | null> {
  try {
    const res = await fetch(`${GATEWAY_URL}/api/v1/ingest/simulate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(batch),
    });
    return (await res.json()) as { accepted: number; duplicatesInWindow?: number; forReview?: number };
  } catch (err) {
    console.error(`[simulador] fallo de envio:`, (err as Error).message);
    return null;
  }
}

async function tick(): Promise<void> {
  for (let n = 1; n <= SIM_DEVICES; n++) {
    const serial = serialForDevice(n);
    const ieId = ieForDevice(n);
    const batch = injector.createBatch(n, ieId, serial);

    if (FAULT_MODE === "link_cut") {
      // Simula alternancia de enlace: si esta caido, bufea; si esta activo, drena
      const cut = Math.random() < 0.3;
      if (cut) {
        injector.bufferLocally(batch);
        console.log(`[simulador] ${serial} link_cut activo: marcacion bufeada (tamano buffer: ${injector.getBufferSize()})`);
        continue;
      } else if (injector.getBufferSize() > 0) {
        const buffered = injector.drainBuffer();
        console.log(`[simulador] ${serial} enlace restablecido: drenando ${buffered.length} lotes bufeados`);
        for (const b of buffered) {
          await sendBatch(b);
        }
      }
    }

    const summary = await sendBatch(batch);
    if (summary) {
      console.log(`[simulador] ${serial} modo=${FAULT_MODE} -> accepted=${summary.accepted} dupWindow=${summary.duplicatesInWindow ?? 0} forReview=${summary.forReview ?? 0}`);
    }

    if (FAULT_MODE === "duplicates_in_window") {
      // Inmediatamente retransmite el mismo lote duplicado
      const dup = injector.createDuplicateBatch(batch);
      const dupSummary = await sendBatch(dup);
      console.log(`[simulador] ${serial} retransmision duplicada -> accepted=${dupSummary?.accepted ?? 0} dupWindow=${dupSummary?.duplicatesInWindow ?? 0}`);
    }
  }
}

async function main(): Promise<void> {
  console.log(`[simulador] ${SIM_DEVICES} dispositivos -> ${GATEWAY_URL} cada ${INTERVAL_MS}ms (modo fallo: ${FAULT_MODE})`);
  console.log("CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL");
  await tick();
  setInterval(tick, INTERVAL_MS);
}
main();
