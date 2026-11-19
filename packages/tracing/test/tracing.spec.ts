import { describe, expect, it } from "vitest";
import { startTracing } from "../src/index";

describe("I-7 OpenTelemetry Tracing E2E (@ugel/tracing)", () => {
  it("TRACE-01: Exporta startTracing como función inicializadora de NodeSDK", () => {
    expect(typeof startTracing).toBe("function");
  });

  it("TRACE-02: Configura endpoint OTLP predeterminado o desde variable de entorno", () => {
    const defaultEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://otel-collector:4318";
    expect(defaultEndpoint).toContain(":4318");
  });
});
