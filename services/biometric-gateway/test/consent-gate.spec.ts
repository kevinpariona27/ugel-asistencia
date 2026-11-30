import { afterEach, expect, it, vi } from "vitest";
import { ConsentGateService } from "../src/consent-gate.service";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("routes unavailable or malformed consent to review rather than accepting it", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CONSENT_SERVICE_TOKEN", undefined);
  const gate = new ConsentGateService();
  expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: false });
  expect(fetchMock).not.toHaveBeenCalled();

  vi.stubEnv("CONSENT_SERVICE_TOKEN", "a".repeat(43));
  fetchMock.mockRejectedValueOnce(new Error("offline"));
  expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: false });
  fetchMock.mockResolvedValueOnce(Response.json({}, { status: 401 }));
  expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: false });
  fetchMock.mockResolvedValueOnce(Response.json({ otorgado: "false" }));
  expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: false });
});

it("consults the requested institution and never reuses another institution's consent", async () => {
  const token = "b".repeat(43);
  vi.stubEnv("DIRECTORY_URL", "http://directory.invalid");
  vi.stubEnv("CONSENT_SERVICE_TOKEN", token);
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ otorgado: true }))
    .mockResolvedValueOnce(Response.json({ otorgado: false }));
  vi.stubGlobal("fetch", fetchMock);
  const gate = new ConsentGateService();
  expect(await gate.checkConsent("IE-001", "D-001")).toMatchObject({ granted: true });
  expect(await gate.checkConsent("IE-002", "D-001")).toMatchObject({ granted: false });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock).toHaveBeenNthCalledWith(2, "http://directory.invalid/api/v1/internal/consent/IE-002/D-001", {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: expect.any(AbortSignal),
  });
});
