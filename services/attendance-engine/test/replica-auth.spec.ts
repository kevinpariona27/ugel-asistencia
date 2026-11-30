import { afterEach, expect, it, vi } from "vitest";
import { ReplicaService } from "../src/replica.service";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("does not start a sync without a dedicated token or forward the token on redirects", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new Error("redirect rejected"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("DIRECTORY_URL", "http://directory.invalid");
  vi.stubEnv("REPLICA_SERVICE_TOKEN", undefined);
  const service = new ReplicaService();
  await expect(service.syncFromDirectory()).rejects.toThrow("REPLICA_SERVICE_TOKEN");
  expect(fetchMock).not.toHaveBeenCalled();

  const token = "a".repeat(43);
  vi.stubEnv("REPLICA_SERVICE_TOKEN", token);
  await expect(service.syncFromDirectory()).rejects.toThrow("redirect rejected");
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith("http://directory.invalid/api/v1/internal/replica/export", {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: expect.any(AbortSignal),
  });
});
