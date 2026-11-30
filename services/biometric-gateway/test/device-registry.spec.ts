import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { quarantineRaw } = vi.hoisted(() => ({ quarantineRaw: vi.fn(async () => 1) }));
vi.mock("../src/db", () => ({ quarantineRaw, getQuarantined: async () => [] }));

const { DeviceRegistryService } = await import("../src/device-registry.service");
const { IngestController } = await import("../src/ingest.controller");
const { IdempotencyService } = await import("../src/idempotency.service");

const TOKEN = "d".repeat(43);
const mark = { userPin: "D-001", type: "IN" as const, deviceTimestamp: "2026-11-18T10:00:00.000Z" };

function exportResponse(devices: Array<{ serial: string; ieCodigo: string; estado?: string }>) {
  return new Response(JSON.stringify(devices.map((d) => ({ estado: "OPERATIVO", ...d }))), { status: 200 });
}

function build() {
  const registry = new DeviceRegistryService();
  const processMark = vi.fn(async (input: { ieId: string }) => ({
    action: "ACCEPT",
    event: { ieId: input.ieId },
  }));
  const publisher = { publishAttendance: vi.fn(async () => undefined) };
  const consent = { checkConsent: vi.fn(async () => ({ granted: true })) };
  const controller = new IngestController(
    publisher as never,
    { processMark } as unknown as InstanceType<typeof IdempotencyService>,
    consent as never,
    registry,
  );
  return { registry, controller, processMark, publisher, consent };
}

beforeEach(() => {
  vi.stubEnv("DEVICE_SERVICE_TOKEN", TOKEN);
  quarantineRaw.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("device registry gate (SR-3)", () => {
  it("loads the catalog with the dedicated token and resolves serial to IE", async () => {
    const fetchMock = vi.fn(async () => exportResponse([{ serial: "SIM-0001", ieCodigo: "IE-001" }]));
    vi.stubGlobal("fetch", fetchMock);
    const { registry } = build();
    await registry.refresh();
    expect(registry.lookup("SIM-0001")).toBe("IE-001");
    expect(registry.lookup("SIM-0002")).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/v1/internal/devices/export");
    expect((init.headers as Record<string, string>)["x-service-token"]).toBe(TOKEN);
  });

  it("quarantines a batch from an unknown serial without accepting any mark", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => exportResponse([{ serial: "SIM-0001", ieCodigo: "IE-001" }])));
    const { registry, controller, processMark } = build();
    await registry.refresh();
    const summary = await controller.simulate({ deviceSerial: "ROGUE-1", ieId: "IE-001", marks: [mark] });
    expect(summary).toMatchObject({ accepted: 0, quarantined: 1, total: 1 });
    expect(processMark).not.toHaveBeenCalled();
    expect(quarantineRaw).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("ROGUE-1"),
      "unregistered_device",
      "ROGUE-1",
    );
  });

  it("quarantines a batch whose ieId differs from the catalog IE", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => exportResponse([{ serial: "SIM-0001", ieCodigo: "IE-001" }])));
    const { registry, controller, processMark } = build();
    await registry.refresh();
    const summary = await controller.simulate({ deviceSerial: "SIM-0001", ieId: "IE-002", marks: [mark] });
    expect(summary).toMatchObject({ accepted: 0, quarantined: 1 });
    expect(processMark).not.toHaveBeenCalled();
    expect(quarantineRaw).toHaveBeenCalledExactlyOnceWith(expect.any(String), "device_ie_mismatch", "SIM-0001");
  });

  it("uses the catalog IE for consent and for every mark of a known serial", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => exportResponse([{ serial: "SIM-0001", ieCodigo: "IE-001" }])));
    const { registry, controller, processMark, consent } = build();
    await registry.refresh();
    const summary = await controller.simulate({ deviceSerial: "SIM-0001", ieId: "IE-001", marks: [mark] });
    expect(summary).toMatchObject({ accepted: 1, quarantined: 0 });
    expect(consent.checkConsent).toHaveBeenCalledWith("IE-001", "D-001");
    expect(processMark).toHaveBeenCalledWith(expect.objectContaining({ ieId: "IE-001", deviceSerial: "SIM-0001" }));
    expect(quarantineRaw).not.toHaveBeenCalled();
  });

  it("takes the catalog IE when the batch carries no ieId", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => exportResponse([{ serial: "SIM-0001", ieCodigo: "IE-001" }])));
    const { registry, controller, processMark } = build();
    await registry.refresh();
    await controller.simulate({ deviceSerial: "SIM-0001", marks: [mark] } as never);
    expect(processMark).toHaveBeenCalledWith(expect.objectContaining({ ieId: "IE-001" }));
  });

  it("keeps the last good snapshot when a later export call fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(exportResponse([{ serial: "SIM-0001", ieCodigo: "IE-001" }]))
      .mockRejectedValueOnce(new Error("directory down"))
      .mockResolvedValueOnce(new Response("boom", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const { registry } = build();
    await registry.refresh();
    await registry.refresh();
    await registry.refresh();
    expect(registry.lookup("SIM-0001")).toBe("IE-001");
  });

  it("treats every serial as unknown when no snapshot was ever loaded (fail closed)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("directory down"); }));
    const { registry, controller, processMark } = build();
    const summary = await controller.simulate({ deviceSerial: "SIM-0001", ieId: "IE-001", marks: [mark] });
    expect(summary).toMatchObject({ accepted: 0, quarantined: 1 });
    expect(processMark).not.toHaveBeenCalled();
    expect(quarantineRaw).toHaveBeenCalledExactlyOnceWith(expect.any(String), "unregistered_device", "SIM-0001");
    expect(registry.lookup("SIM-0001")).toBeUndefined();
  });

  it("refreshes on demand when a serial is unknown so a new device is picked up", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(exportResponse([{ serial: "SIM-0001", ieCodigo: "IE-001" }]));
    vi.stubGlobal("fetch", fetchMock);
    const { registry } = build();
    // First lookup has never loaded: resolve() triggers the on-demand load.
    expect(await registry.resolve("SIM-0001")).toBe("IE-001");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ignores devices that are not operational", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => exportResponse([
      { serial: "SIM-0001", ieCodigo: "IE-001", estado: "BAJA" },
    ])));
    const { registry } = build();
    await registry.refresh();
    expect(registry.lookup("SIM-0001")).toBeUndefined();
  });
});
