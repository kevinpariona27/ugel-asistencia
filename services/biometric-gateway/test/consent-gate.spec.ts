import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVICE_TOKEN_HEADER } from "@ugel/contracts";
import { ConsentGateService } from "../src/consent-gate.service";

const TOKEN = "test-service-token-0123456789abcdef01234567";

describe("consent gate service-to-service auth", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.SERVICE_TOKEN;
  });

  it("sends the service token when querying the directory", async () => {
    process.env.SERVICE_TOKEN = TOKEN;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ otorgado: true, estado: "OTORGADO" })));
    vi.stubGlobal("fetch", fetchMock);

    const result = await new ConsentGateService().checkConsent("D-001");

    expect(result.granted).toBe(true);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get(SERVICE_TOKEN_HEADER)).toBe(TOKEN);
  });

  it.each([401, 403])("fails closed when the directory rejects the service token (%i)", async (status) => {
    process.env.SERVICE_TOKEN = TOKEN;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("denied", { status })));

    const result = await new ConsentGateService().checkConsent("D-020");

    expect(result.granted).toBe(false);
    expect(result.reason).toBe("consent_service_unauthorized");
  });
});
