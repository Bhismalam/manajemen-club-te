import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("prisma client tanpa DATABASE_URL", () => {
  const saved = { url: process.env.DATABASE_URL, phase: process.env.NEXT_PHASE };

  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as { prisma?: unknown }).prisma;
    process.env.DATABASE_URL = "";
    delete process.env.NEXT_PHASE;
  });

  afterEach(() => {
    if (saved.url === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved.url;
    if (saved.phase === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = saved.phase;
  });

  it("runtime: tetap error", async () => {
    await expect(import("./prisma")).rejects.toThrow("DATABASE_URL is not set");
  });

  it("fase build: memakai placeholder tanpa membuka koneksi", async () => {
    process.env.NEXT_PHASE = "phase-production-build";
    await expect(import("./prisma")).resolves.toHaveProperty("prisma");
  });
});
