// Orden critico: tracing ANTES de cargar el resto (packages/tracing/src/index.ts)
import { startTracing } from "@ugel/tracing";
startTracing("biometric-gateway");
import("./app");
