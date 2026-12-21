import { afterEach, describe, expect, it } from "vitest";

import { pgConfig } from "./pg-config";

const URL_WITH_SSL =
  "postgresql://user:pw@db.example.supabase.co:6543/postgres?sslmode=require&pgbouncer=true";

describe("pgConfig", () => {
  afterEach(() => {
    delete process.env.DATABASE_CA_CERT;
    delete process.env.DATABASE_POOL_MAX;
  });

  it("tanpa CA: URL dipakai apa adanya (Postgres lokal)", () => {
    expect(pgConfig("postgresql://u@localhost:5432/db")).toMatchObject({
      connectionString: "postgresql://u@localhost:5432/db",
    });
    expect(pgConfig("postgresql://u@localhost:5432/db").ssl).toBeUndefined();
  });

  it("dengan CA: TLS terverifikasi dan parameter ssl di URL dibuang", () => {
    process.env.DATABASE_CA_CERT = "-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----";
    const config = pgConfig(URL_WITH_SSL);
    expect(config.ssl).toEqual({
      ca: "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
      rejectUnauthorized: true,
    });
    expect(config.connectionString).not.toContain("sslmode");
    expect(config.connectionString).toContain("pgbouncer=true");
  });

  it("pool kecil di kedua cabang (serverless + pooler Supabase)", () => {
    for (const ca of [undefined, "-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----"]) {
      if (ca) process.env.DATABASE_CA_CERT = ca;
      expect(pgConfig(URL_WITH_SSL)).toMatchObject({
        max: 3,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
      });
    }
  });

  it("DATABASE_POOL_MAX dihormati; nilai tak valid kembali ke default", () => {
    process.env.DATABASE_POOL_MAX = "8";
    expect(pgConfig(URL_WITH_SSL).max).toBe(8);
    for (const bad of ["0", "-2", "abc", "1.5", ""]) {
      process.env.DATABASE_POOL_MAX = bad;
      expect(pgConfig(URL_WITH_SSL).max).toBe(3);
    }
  });
});
