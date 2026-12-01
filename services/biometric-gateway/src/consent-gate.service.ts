import { Injectable } from "@nestjs/common";
import { readRequiredSecret, SERVICE_TOKEN_HEADER } from "@ugel/contracts";

export interface ConsentCheckResult {
  granted: boolean;
  reason?: string;
}

@Injectable()
export class ConsentGateService {
  private readonly cache = new Map<string, { granted: boolean; expiresAt: number }>();

  async checkConsent(institution: string, userPin: string): Promise<ConsentCheckResult> {
    // Read outside the try: a missing or short token is a configuration error, never a reason to fail open.
    const token = readRequiredSecret("CONSENT_SERVICE_TOKEN");
    const unavailable = { granted: false, reason: "consent_unavailable" };
    if (!institution || !userPin) return unavailable;
    const key = JSON.stringify([institution, userPin]);
    const cached = this.cache.get(key);
    const now = Date.now();
    if (cached && now < cached.expiresAt) {
      return cached.granted ? { granted: true } : { granted: false, reason: "consent_required_or_revoked" };
    }
    this.cache.delete(key);

    const directoryUrl = process.env.DIRECTORY_URL ?? "http://institution-directory:3003";
    try {
      const url = `${directoryUrl}/api/v1/internal/consent/${encodeURIComponent(institution)}/${encodeURIComponent(userPin)}`;
      const response = await fetch(url, {
        headers: { [SERVICE_TOKEN_HEADER]: token },
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      });
      if (response.status === 401 || response.status === 403) {
        // Token mismatch is a misconfiguration: never fail open. The mark goes to FOR_REVIEW (zero loss).
        console.error(`[biometric-gateway] directory rechazó el token de servicio (HTTP ${response.status})`);
        return { granted: false, reason: "consent_service_unauthorized" };
      }
      if (!response.ok) {
        console.warn(`[biometric-gateway] directory respondió HTTP ${response.status} al consultar consentimiento`);
        return unavailable;
      }
      const data = await response.json();
      if (typeof data?.otorgado !== "boolean") return unavailable;
      if (this.cache.size >= 10_000) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, { granted: data.otorgado, expiresAt: now + 1000 });
      return data.otorgado ? { granted: true } : { granted: false, reason: "consent_required_or_revoked" };
    } catch (err) {
      console.warn(`[biometric-gateway] no se pudo consultar consentimiento para ${userPin}:`, (err as Error)?.message);
      return unavailable;
    }
  }

  clearCache(userPin?: string): void {
    if (userPin === undefined) { this.cache.clear(); return; }
    for (const key of this.cache.keys()) {
      if (JSON.parse(key)[1] === userPin) this.cache.delete(key);
    }
  }
}
