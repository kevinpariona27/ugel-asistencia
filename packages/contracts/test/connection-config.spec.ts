import { afterEach, describe, expect, it, vi } from "vitest";
import { readRequiredUrl } from "../src/index";

afterEach(() => vi.unstubAllEnvs());

describe("readRequiredUrl", () => {
  it("throws when the variable is missing", () => {
    vi.stubEnv("RABBITMQ_URL", undefined);
    expect(() => readRequiredUrl("RABBITMQ_URL")).toThrow("RABBITMQ_URL");
  });

  it("throws when the variable is empty", () => {
    vi.stubEnv("DATABASE_URL", "");
    expect(() => readRequiredUrl("DATABASE_URL")).toThrow("DATABASE_URL");
  });

  it("returns the configured value without length restrictions", () => {
    vi.stubEnv("RABBITMQ_URL", "amqp://u:p@h:5672");
    expect(readRequiredUrl("RABBITMQ_URL")).toBe("amqp://u:p@h:5672");
  });
});
