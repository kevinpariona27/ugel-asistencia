import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVICE_TOKEN_HEADER } from "@ugel/contracts";
import { ReplicaService } from "../src/replica.service";

const TOKEN = "test-replica-token-0123456789abcdef0123456789";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("replica sync service-to-service auth", () => {
  it("does not start a sync without a dedicated token or forward the token on redirects", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("redirect rejected"));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("DIRECTORY_URL", "http://directory.invalid");
    vi.stubEnv("REPLICA_SERVICE_TOKEN", undefined);
    const service = new ReplicaService();
    await expect(service.syncFromDirectory()).rejects.toThrow("REPLICA_SERVICE_TOKEN");
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("REPLICA_SERVICE_TOKEN", TOKEN);
    await expect(service.syncFromDirectory()).rejects.toThrow("redirect rejected");
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("http://directory.invalid/api/v1/internal/replica/export", {
      headers: { [SERVICE_TOKEN_HEADER]: TOKEN },
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  it("sends the replica token when exporting master data from the directory", async () => {
    vi.stubEnv("REPLICA_SERVICE_TOKEN", TOKEN);
    const fetchMock = vi.fn(async () => new Response("denied", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(new ReplicaService().syncFromDirectory()).rejects.toThrow(/401/);

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get(SERVICE_TOKEN_HEADER)).toBe(TOKEN);
  });
});
