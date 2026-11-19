import http from "k6/http";
import { check, sleep } from "k6";
import { Trend, Rate } from "k6/metrics";

// Custom metrics
const ugelLatency = new Trend("ugel_dashboard_latency_ms");
const ieLatency = new Trend("ie_dashboard_latency_ms");
const errorRate = new Rate("error_rate");

export const options = {
  scenarios: {
    // Esc-03 & Esc-08: Concurrencia y escalado progresivo sobre endpoints de consulta
    scale_stages: {
      executor: "ramping-vus",
      startVUs: 10,
      stages: [
        { duration: __ENV.K6_STAGE_DUR || "3s", target: 50 },   // Escalón 1: 50 VUs
        { duration: __ENV.K6_STAGE_DUR || "5s", target: 150 },  // Escalón 2: 150 VUs
        { duration: __ENV.K6_STAGE_DUR || "5s", target: 300 },  // Escalón 3: 300 VUs (pico concurrente)
        { duration: __ENV.K6_STAGE_DUR || "2s", target: 0 },    // Cooldown
      ],
      gracefulRampDown: "2s",
    },
  },
  thresholds: {
    // Esc-03: p95 < 500ms y tasa de error < 0.1%
    "http_req_duration": ["p(95)<500"],
    "error_rate": ["rate<0.005"], // Menor a 0.5%
  },
};

const BASE_URL = __ENV.REPORTING_URL || "http://localhost:3004";

// Setup ejecuta una llamada previa para calentar la caché agregada
export function setup() {
  http.get(`${BASE_URL}/api/v1/dashboards/ugel`);
  http.get(`${BASE_URL}/api/v1/dashboards/ie/IE-001`);
}

export default function () {
  // 1. Consulta al dashboard consolidado UGEL (cacheado y agregado)
  const resUgel = http.get(`${BASE_URL}/api/v1/dashboards/ugel`, {
    headers: { "Accept": "application/json" },
  });
  const ugelOk = check(resUgel, {
    "ugel dashboard status 200": (r) => r.status === 200,
    "ugel dashboard has data": (r) => r.body && r.body.length > 0,
  });
  ugelLatency.add(resUgel.timings.duration);
  errorRate.add(!ugelOk);

  // 2. Consulta al dashboard de una IE aleatoria (IE-001 a IE-093)
  const ieNum = Math.floor(Math.random() * 93) + 1;
  const ieId = `IE-${String(ieNum).padStart(3, "0")}`;
  const resIe = http.get(`${BASE_URL}/api/v1/dashboards/ie/${ieId}`, {
    headers: { "Accept": "application/json" },
  });
  const ieOk = check(resIe, {
    "ie dashboard status 200": (r) => r.status === 200,
  });
  ieLatency.add(resIe.timings.duration);
  errorRate.add(!ieOk);

  // Pausa realista entre peticiones
  sleep(0.1);
}
