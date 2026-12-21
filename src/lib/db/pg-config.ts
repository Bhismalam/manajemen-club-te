import type { PoolConfig } from "pg";

// Konfigurasi koneksi node-postgres untuk Prisma (aplikasi & script CLI).
// Produksi (Supabase): isi DATABASE_CA_CERT dengan sertifikat CA Supabase (PEM) agar koneksi
// TLS terverifikasi penuh. Parameter ssl* di URL dibuang supaya tidak menimpa pengaturan ini.
// Tanpa DATABASE_CA_CERT (mis. Postgres lokal), URL dipakai apa adanya.
//
// Pool kecil per proses: tiap instance serverless membuat pool sendiri, dan pool pooler Supabase
// hanya ~15 koneksi. Default `pg` (10/proses) membuatnya habis (EMAXCONNSESSION) saat ada beberapa
// instance. Naikkan lewat DATABASE_POOL_MAX hanya bila pool pooler juga dinaikkan.
const DEFAULT_POOL_MAX = 3;

function poolOptions(): Pick<PoolConfig, "max" | "idleTimeoutMillis" | "connectionTimeoutMillis"> {
  const max = Number(process.env.DATABASE_POOL_MAX);
  return {
    max: Number.isInteger(max) && max > 0 ? max : DEFAULT_POOL_MAX,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  };
}

export function pgConfig(connectionString: string): PoolConfig {
  const ca = process.env.DATABASE_CA_CERT?.replace(/\\n/g, "\n").trim();
  if (!ca) return { connectionString, ...poolOptions() };

  const url = new URL(connectionString);
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith("ssl") || key === "uselibpqcompat") url.searchParams.delete(key);
  }
  return {
    connectionString: url.toString(),
    ssl: { ca, rejectUnauthorized: true },
    ...poolOptions(),
  };
}
