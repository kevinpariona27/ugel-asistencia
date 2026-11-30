import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { readRequiredSecret, SERVICE_TOKEN_HEADER } from "@ugel/contracts";

const REFRESH_INTERVAL_MS = Number(process.env.DEVICE_REGISTRY_REFRESH_MS ?? 60_000);
/** An unknown serial triggers at most one on-demand reload per this window. */
const ON_DEMAND_MIN_GAP_MS = 5_000;
const MAX_EXPORT_DEVICES = 100_000;

/**
 * In-memory copy of the device catalog owned by institution-directory (SR-3, ADR-003 section 6).
 * Fails closed: with no snapshot ever loaded every serial is unknown, so batches go to quarantine.
 * A failed refresh keeps the last good snapshot.
 */
@Injectable()
export class DeviceRegistryService implements OnModuleInit, OnModuleDestroy {
  private snapshot: ReadonlyMap<string, string> | undefined;
  private lastAttemptAt = 0;
  private timer?: NodeJS.Timeout;

  onModuleInit(): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** IE code registered for the serial in the last good snapshot, or undefined when unknown. */
  lookup(serial: unknown): string | undefined {
    if (typeof serial !== "string") return undefined;
    return this.snapshot?.get(serial);
  }

  /** Like lookup, but reloads the catalog once (rate-limited) when the serial is unknown. */
  async resolve(serial: unknown): Promise<string | undefined> {
    const known = this.lookup(serial);
    if (known !== undefined || typeof serial !== "string") return known;
    if (Date.now() - this.lastAttemptAt >= ON_DEMAND_MIN_GAP_MS) await this.refresh();
    return this.lookup(serial);
  }

  /** Reloads the catalog; never throws and never discards the last good snapshot on failure. */
  async refresh(): Promise<void> {
    this.lastAttemptAt = Date.now();
    let token: string;
    try {
      token = readRequiredSecret("DEVICE_SERVICE_TOKEN");
    } catch (err) {
      console.error(`[biometric-gateway] DEVICE_SERVICE_TOKEN no válido: ${(err as Error).message}`);
      return;
    }
    const directoryUrl = process.env.DIRECTORY_URL ?? "http://institution-directory:3003";
    try {
      const response = await fetch(`${directoryUrl}/api/v1/internal/devices/export`, {
        headers: { [SERVICE_TOKEN_HEADER]: token },
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) {
        console.warn(`[biometric-gateway] catálogo de dispositivos: HTTP ${response.status}; se conserva la última copia`);
        return;
      }
      const body: unknown = await response.json();
      if (!Array.isArray(body) || body.length > MAX_EXPORT_DEVICES) {
        console.warn("[biometric-gateway] catálogo de dispositivos con formato no válido; se conserva la última copia");
        return;
      }
      const next = new Map<string, string>();
      for (const row of body) {
        if (
          row && typeof row.serial === "string" && typeof row.ieCodigo === "string" &&
          row.serial !== "" && row.ieCodigo !== "" && row.estado === "OPERATIVO"
        ) {
          next.set(row.serial, row.ieCodigo);
        }
      }
      this.snapshot = next;
    } catch (err) {
      console.warn(`[biometric-gateway] no se pudo cargar el catálogo de dispositivos: ${(err as Error)?.message}`);
    }
  }
}
