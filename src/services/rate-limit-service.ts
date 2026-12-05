import "server-only";

import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/db/prisma";
import { AppError } from "@/lib/errors";

// Rate limit aksi aplikasi (di luar endpoint Better Auth), per user per aksi, jendela tetap.
// Memakai tabel `rate_limit` Better Auth dengan prefix kunci "app:" (kunci Better Auth berbentuk
// "ip|path", jadi tidak bentrok). Satu UPSERT atomik: aman untuk request bersamaan.
// Kolom `lastRequest` di sini berarti awal jendela (ms).

export const RATE_LIMITS = {
  registration: { max: 20, windowSeconds: 60 },
  export: { max: 10, windowSeconds: 60 },
  upload: { max: 10, windowSeconds: 60 },
  results: { max: 60, windowSeconds: 60 },
  passwordReset: { max: 10, windowSeconds: 60 },
  evaluation: { max: 20, windowSeconds: 60 },
  download: { max: 30, windowSeconds: 60 },
  payment: { max: 30, windowSeconds: 60 },
  // Login gagal per akun (kunci = hash email), di samping batas per IP milik Better Auth.
  loginFailure: { max: 10, windowSeconds: 60 * 60 },
} as const;

export type RateLimitName = keyof typeof RATE_LIMITS;

const LIMITED = () =>
  new AppError("RATE_LIMITED", "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.");

const keyFor = (name: RateLimitName, subject: string) => `app:${name}:${subject}`;

// Satu UPSERT atomik; mengembalikan jumlah hit dalam jendela saat ini.
async function recordHit(name: RateLimitName, subject: string, now: number): Promise<number> {
  const { windowSeconds } = RATE_LIMITS[name];
  const windowStart = BigInt(now - windowSeconds * 1000);
  const nowMs = BigInt(now);

  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "rate_limit" ("id", "key", "count", "lastRequest")
    VALUES (${randomUUID()}, ${keyFor(name, subject)}, 1, ${nowMs})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "rate_limit"."lastRequest" < ${windowStart} THEN 1
                     ELSE "rate_limit"."count" + 1 END,
      "lastRequest" = CASE WHEN "rate_limit"."lastRequest" < ${windowStart} THEN ${nowMs}
                           ELSE "rate_limit"."lastRequest" END
    RETURNING "count"`;
  return row?.count ?? 0;
}

// Catat satu hit dan tolak bila melewati batas.
export async function enforceRateLimit(name: RateLimitName, subject: string, now = Date.now()) {
  if ((await recordHit(name, subject, now)) > RATE_LIMITS[name].max) throw LIMITED();
}

// Catat satu hit tanpa menolak (mis. login gagal), dipakai bersama `assertNotRateLimited`.
export async function recordRateLimitHit(name: RateLimitName, subject: string, now = Date.now()) {
  await recordHit(name, subject, now);
}

// Hanya memeriksa (tidak menambah hitungan): tolak bila hit dalam jendela sudah mencapai batas.
export async function assertNotRateLimited(name: RateLimitName, subject: string, now = Date.now()) {
  const { max, windowSeconds } = RATE_LIMITS[name];
  const row = await prisma.rateLimit.findUnique({
    where: { key: keyFor(name, subject) },
    select: { count: true, lastRequest: true },
  });
  if (row && row.lastRequest >= BigInt(now - windowSeconds * 1000) && row.count >= max) {
    throw LIMITED();
  }
}

// Hapus hitungan (mis. setelah login berhasil).
export async function resetRateLimit(name: RateLimitName, subject: string) {
  await prisma.rateLimit.deleteMany({ where: { key: keyFor(name, subject) } });
}
