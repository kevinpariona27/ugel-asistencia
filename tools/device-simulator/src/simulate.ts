import { FaultInjector, type FaultMode, type MarkPattern } from "./fault-injector";

/**
 * DeviceSimulator — simulador a escala completa (93 dispositivos) para I-6.
 * CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL (criterio de la Fase 4).
 * Incluye inyectores de fallo: link_cut, duplicates_in_window, clock_drift, stale_batch
 * y modo ráfaga concurrente de 93 dispositivos para validación de latencia p95 < 1 s (Esc-02).
 */
const GATEWAY_URL = process.env.GATEWAY_URL ?? "http://biometric-gateway:3001";
const SIM_DEVICES = Number(process.env.SIM_DEVICES ?? 93);
const INTERVAL_MS = Number(process.env.SIM_INTERVAL_MS ?? 5000);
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
    if (summary && n <= 5) {
      console.log(`[simulador] ${serial} modo=${FAULT_MODE} -> accepted=${summary.accepted} dupWindow=${summary.duplicatesInWindow ?? 0} forReview=${summary.forReview ?? 0}`);
    }

    if (FAULT_MODE === "duplicates_in_window") {
      const dup = injector.createDuplicateBatch(batch);
      const dupSummary = await sendBatch(dup);
      if (n <= 5) {
        console.log(`[simulador] ${serial} retransmision duplicada -> accepted=${dupSummary?.accepted ?? 0} dupWindow=${dupSummary?.duplicatesInWindow ?? 0}`);
      }
    }
  }
}

async function runBurst(): Promise<void> {
  console.log(`=== Ejecutando rafaga a escala de ${SIM_DEVICES} dispositivos hacia ${GATEWAY_URL} ===`);
  console.log("CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL");

  const metrics = await injector.simulateScaleBurst(GATEWAY_URL, SIM_DEVICES, "realistic");

  console.log(`Dispositivos enviados: ${metrics.totalSent}`);
  console.log(`Marcaciones aceptadas: ${metrics.accepted}`);
  console.log(`Marcaciones forReview: ${metrics.forReview}`);
  console.log(`Errores de red/HTTP:   ${metrics.errors}`);
  console.log(`Latencias (ms):        min=${metrics.latenciesMs.min} avg=${metrics.latenciesMs.avg} max=${metrics.latenciesMs.max}`);
  console.log(`Percentiles:           p50=${metrics.latenciesMs.p50}ms p90=${metrics.latenciesMs.p90}ms p95=${metrics.latenciesMs.p95}ms`);
  console.log(`Criterio Esc-02 p95 < 1s: ${metrics.p95Passed ? "CUMPLIDO (PASS)" : "FALLIDO (FAIL)"}`);

  if (metrics.errors > 0 || !metrics.p95Passed) {
    process.exit(1);
  }
}

async function main(): Promise<void> {
  if (process.argv.includes("--burst")) {
    await runBurst();
    return;
  }

  console.log(`[simulador] ${SIM_DEVICES} dispositivos -> ${GATEWAY_URL} cada ${INTERVAL_MS}ms (modo fallo: ${FAULT_MODE})`);
  console.log("CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL");
  await tick();
  setInterval(tick, INTERVAL_MS);
}

main();
