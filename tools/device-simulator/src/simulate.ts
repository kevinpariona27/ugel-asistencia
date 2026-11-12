/**
 * DeviceSimulator — walking skeleton (I-1).
 * CONFORME A ESPECIFICACION PUBLICA - NO VALIDADO CONTRA EL MB560-VL (criterio de la Fase 4).
 * Skeleton: envia lotes por el endpoint /api/v1/ingest/simulate del gateway.
 * I-6: protocolo PUSH/ADMS con fuente citada por campo, 93 dispositivos y fallos inyectables.
 */
const GATEWAY_URL = process.env.GATEWAY_URL ?? "http://biometric-gateway:3001";
const SIM_DEVICES = Number(process.env.SIM_DEVICES ?? 5);
const INTERVAL_MS = Number(process.env.SIM_INTERVAL_MS ?? 3000);

// 4 docentes sinteticos por II.EE. (coincide con la semilla del engine)
const PINES_POR_IE = 4;

function ieForDevice(n: number): string {
  return `IE-${String(n).padStart(3, "0")}`;
}

function serialForDevice(n: number): string {
  return `SIM-${String(n).padStart(4, "0")}`;
}

function buildMark(deviceN: number): { userPin: string; type: "IN" | "OUT"; deviceTimestamp: string } {
  const base = (deviceN - 1) * PINES_POR_IE;
  const pinIdx = base + (Math.floor(Math.random() * PINES_POR_IE) + 1);
  const type = Math.random() < 0.5 ? "IN" : "OUT";
  return {
    userPin: `D-${String(pinIdx).padStart(3, "0")}`,
    type,
    deviceTimestamp: new Date().toISOString(),
  };
}

async function tick(): Promise<void> {
  for (let n = 1; n <= SIM_DEVICES; n++) {
    const mark = buildMark(n);
    const body = {
      deviceSerial: serialForDevice(n),
      ieId: ieForDevice(n),
      marks: [mark],
    };
    try {
      const res = await fetch(`${GATEWAY_URL}/api/v1/ingest/simulate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const summary = (await res.json()) as { accepted: number };
      console.log(`[simulador] ${serialForDevice(n)} ${mark.userPin} ${mark.type} -> accepted=${summary.accepted}`);
    } catch (err) {
      console.error(`[simulador] ${serialForDevice(n)} fallo:`, (err as Error).message);
    }
  }
}

async function main(): Promise<void> {
  console.log(`[simulador] ${SIM_DEVICES} dispositivos -> ${GATEWAY_URL} cada ${INTERVAL_MS}ms`);
  await tick();
  setInterval(tick, INTERVAL_MS);
}
main();
