/**
 * Bootstrap de OpenTelemetry compartido (ADR-008, trazabilidad E2E del criterio 9 de la Fase 4).
 * Debe llamarse ANTES de cargar el resto del servicio: main.ts -> startTracing() -> import('./app').
 * Propagacion W3C (traceparent) por cabeceras HTTP y por propiedades de mensajes RabbitMQ
 * (instrumentacion amqplib del auto-instrumentations).
 */
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

export function startTracing(serviceName: string): void {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://otel-collector:4318";
  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }),
    instrumentations: [
      getNodeAutoInstrumentations({
        // Skeleton: HTTP + pg + amqplib son los tramos del flujo critico.
        "@opentelemetry/instrumentation-fs": { enabled: false },
      }),
    ],
  });
  sdk.start();
  console.log(`[tracing] OTel iniciado: ${serviceName} -> ${endpoint}`);
}
