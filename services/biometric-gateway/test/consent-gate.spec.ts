import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVICE_TOKEN_HEADER } from "@ugel/contracts";
import { ConsentGateService } from "../src/consent-gate.service";

const TOKEN = "test-consent-token-0123456789abcdef0123456789";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("consent gate service-to-service auth", () => {
  it("fails with a configuration error, never open, when the consent token is missing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("CONSENT_SERVICE_TOKEN", undefined);
    await expect(new ConsentGateService().checkConsent("IE-001", "D-001")).rejects.toThrow("CONSENT_SERVICE_TOKEN");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("routes unavailable or malformed consent to review rather than accepting it", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("CONSENT_SERVICE_TOKEN", TOKEN);
    const gate = new ConsentGateService();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: false });
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: false });
    fetchMock.mockResolvedValueOnce(Response.json({ otorgado: "false" }));
    expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: false });
  });

  it("consults the requested institution and never reuses another institution's consent", async () => {
    vi.stubEnv("DIRECTORY_URL", "http://directory.invalid");
    vi.stubEnv("CONSENT_SERVICE_TOKEN", TOKEN);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ otorgado: true }))
      .mockResolvedValueOnce(Response.json({ otorgado: false }));
    vi.stubGlobal("fetch", fetchMock);
    const gate = new ConsentGateService();
    expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: true });
    expect(await gate.checkConsent("IE-002", "D-001")).toMatchObject({ granted: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(2, "http://directory.invalid/api/v1/internal/consent/IE-002/D-001", {
      headers: { [SERVICE_TOKEN_HEADER]: TOKEN },
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  it("sends the consent token when querying the directory", async () => {
    vi.stubEnv("CONSENT_SERVICE_TOKEN", TOKEN);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ otorgado: true })));
    vi.stubGlobal("fetch", fetchMock);

    const result = await new ConsentGateService().checkConsent("IE-001", "D-001");

    expect(result.granted).toBe(true);
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(new Headers(init.headers).get(SERVICE_TOKEN_HEADER)).toBe(TOKEN);
  });

  it.each([401, 403])("fails closed when the directory rejects the service token (%i)", async (status) => {
    vi.stubEnv("CONSENT_SERVICE_TOKEN", TOKEN);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("denied", { status })));

    const result = await new ConsentGateService().checkConsent("IE-005", "D-020");

    expect(result.granted).toBe(false);
    expect(result.reason).toBe("consent_service_unauthorized");
  });
});
