import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVICE_TOKEN_HEADER } from "@ugel/contracts";
import { ReplicaService } from "../src/replica.service";

const TOKEN = "test-service-token-0123456789abcdef01234567";

describe("replica sync service-to-service auth", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.SERVICE_TOKEN;
  });

  it("sends the service token when exporting master data from the directory", async () => {
    process.env.SERVICE_TOKEN = TOKEN;
    const fetchMock = vi.fn(async () => new Response("denied", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(new ReplicaService().syncFromDirectory()).rejects.toThrow(/401/);

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get(SERVICE_TOKEN_HEADER)).toBe(TOKEN);
  });
});
