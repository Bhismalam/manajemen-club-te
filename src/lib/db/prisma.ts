import "server-only";

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";

import { pgConfig } from "./pg-config";

// Preview Vercel sengaja tanpa database. Saat `next build` (fase pengumpulan data halaman) modul ini
// diimpor tanpa query, dan pool `pg` baru membuka koneksi saat query pertama, jadi placeholder aman.
// Di runtime tanpa DATABASE_URL tetap error.
const BUILD_PHASE_URL =
  "postgresql://no-database-configured:no@localhost:5432/no_database_configured";

function createPrismaClient() {
  const connectionString =
    process.env.DATABASE_URL ||
    (process.env.NEXT_PHASE === "phase-production-build" ? BUILD_PHASE_URL : undefined);
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }

  const adapter = new PrismaPg(pgConfig(connectionString));
  return new PrismaClient({ adapter });
}

// Satu instance per proses; di development disimpan di globalThis agar HMR tidak membuat pool baru.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
