import { config } from "dotenv";
import { defineConfig } from "prisma/config";

// Samakan sumber env dengan Next.js: .env.local lebih prioritas daripada .env.
config({ path: [".env.local", ".env"], quiet: true });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Migrasi memakai koneksi langsung (DIRECT_URL) bila ada, karena pooler mode transaksi
    // (Supabase port 6543) tidak cocok untuk migrasi. Runtime aplikasi tetap DATABASE_URL.
    //
    // Tanpa env (preview Vercel sengaja tanpa database; `prisma generate` di postinstall tidak
    // butuh koneksi) dipakai URL placeholder: perintah yang benar-benar butuh database
    // (migrate) tetap gagal dengan error koneksi, bukan memakai database yang salah.
    url:
      process.env.DIRECT_URL ||
      process.env.DATABASE_URL ||
      "postgresql://no-database-configured:no@localhost:5432/no_database_configured",
  },
});
