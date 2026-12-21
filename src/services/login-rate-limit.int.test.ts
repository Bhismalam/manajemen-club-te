import { describe, expect, it } from "vitest";

import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";

import {
  assertNotRateLimited,
  RATE_LIMITS,
  recordRateLimitHit,
  resetRateLimit,
} from "./rate-limit-service";

const { max, windowSeconds } = RATE_LIMITS.loginFailure;

describe("rate limit login gagal (service)", () => {
  it("menolak setelah mencapai batas, tanpa menambah hitungan saat hanya diperiksa", async () => {
    const now = Date.now();
    for (let i = 0; i < max - 1; i++) await recordRateLimitHit("loginFailure", "a", now);
    await assertNotRateLimited("loginFailure", "a", now);
    await assertNotRateLimited("loginFailure", "a", now); // memeriksa tidak menghitung

    await recordRateLimitHit("loginFailure", "a", now);
    await expect(assertNotRateLimited("loginFailure", "a", now)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("jendela kedaluwarsa dan akun lain tidak terpengaruh", async () => {
    const now = Date.now();
    for (let i = 0; i < max; i++) await recordRateLimitHit("loginFailure", "a", now);
    await assertNotRateLimited("loginFailure", "b", now);
    await assertNotRateLimited("loginFailure", "a", now + windowSeconds * 1000 + 1);
  });

  it("reset menghapus hitungan", async () => {
    for (let i = 0; i < max; i++) await recordRateLimitHit("loginFailure", "a");
    await resetRateLimit("loginFailure", "a");
    await assertNotRateLimited("loginFailure", "a");
  });
});

describe("sign-in email: batas per akun", () => {
  const attempt = (email: string) =>
    auth.api.signInEmail({ body: { email, password: "salah-salah-1" } });

  it("mengunci setelah banyak kegagalan, lalu menolak dengan 429 (email tak peka huruf besar)", async () => {
    for (let i = 0; i < max; i++) {
      await expect(attempt("korban@club.local")).rejects.toMatchObject({ statusCode: 401 });
    }
    await expect(attempt("KORBAN@club.local ")).rejects.toMatchObject({
      statusCode: 429,
      body: { code: "ACCOUNT_TEMPORARILY_LOCKED" },
    });
    // Akun lain tetap dilayani (hanya gagal kredensial).
    await expect(attempt("lain@club.local")).rejects.toMatchObject({ statusCode: 401 });
  });

  it("tidak menyimpan email mentah di tabel rate_limit", async () => {
    await expect(attempt("rahasia@club.local")).rejects.toBeDefined();
    const keys = (await prisma.rateLimit.findMany({ select: { key: true } })).map((r) => r.key);
    expect(keys.some((k) => k.includes("rahasia"))).toBe(false);
    expect(keys.some((k) => k.startsWith("app:loginFailure:"))).toBe(true);
  });
});
