import { Injectable } from "@nestjs/common";

export interface ConsentCheckResult {
  granted: boolean;
  reason?: string;
}

@Injectable()
export class ConsentGateService {
  private readonly cache = new Map<string, { otorgado: boolean; timestamp: number }>();
  private readonly ttlMs = 1_000; // 1s cache (invalida rápido en actualizaciones)

  async checkConsent(userPin: string): Promise<ConsentCheckResult> {
    const cached = this.cache.get(userPin);
    const now = Date.now();
    if (cached && now - cached.timestamp < this.ttlMs) {
      return {
        granted: cached.otorgado,
        reason: cached.otorgado ? undefined : "consent_required_or_revoked",
      };
    }

    const directoryUrl = process.env.DIRECTORY_URL ?? "http://institution-directory:3003";
    try {
      const res = await fetch(`${directoryUrl}/api/v1/consent/${encodeURIComponent(userPin)}`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const data = (await res.json()) as { otorgado: boolean; estado: string };
        const granted = Boolean(data.otorgado);
        this.cache.set(userPin, { otorgado: granted, timestamp: now });
        return {
          granted,
          reason: granted ? undefined : "consent_required_or_revoked",
        };
      }
    } catch (err) {
      console.warn(`[biometric-gateway] no se pudo consultar consentimiento para ${userPin}:`, (err as any)?.message);
    }

    // Si no se puede consultar y no está en caché, permitir por resiliencia
    return { granted: true };
  }

  clearCache(userPin?: string): void {
    if (userPin) {
      this.cache.delete(userPin);
    } else {
      this.cache.clear();
    }
  }
}
