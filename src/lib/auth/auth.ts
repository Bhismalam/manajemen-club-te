import "server-only";

import { createHash } from "node:crypto";

import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { admin, twoFactor } from "better-auth/plugins";
import { adminAc, userAc } from "better-auth/plugins/admin/access";

import { prisma } from "@/lib/db/prisma";
import { writeAuditLog } from "@/services/audit-log-service";
import { isEmailEnabled, sendEmail } from "@/services/email-service";
import {
  assertNotRateLimited,
  recordRateLimitHit,
  resetRateLimit,
} from "@/services/rate-limit-service";

export const ACCOUNT_DISABLED_CODE = "ACCOUNT_DISABLED";
export const ADMIN_MFA_REQUIRED_CODE = "ADMIN_MFA_REQUIRED";
export const TOTP_CODE_REUSED_CODE = "TOTP_CODE_REUSED";

// Kode TOTP berlaku ±1 periode (30 detik) di sekitar waktu sekarang; kode yang sudah dipakai
// ditolak selama rentang itu agar tidak bisa diputar ulang (mis. kode yang terlihat orang lain).
const TOTP_REPLAY_WINDOW_MS = 90_000;

// Kunci rate limit login per akun: hash email (tanpa menyimpan email mentah di tabel rate_limit).
function loginAttemptSubject(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function totpReplayKey(userId: string, code: string) {
  return `totp-used:${createHash("sha256").update(`${userId}:${code}`).digest("hex")}`;
}

// Endpoint yang mengembalikan token session di body JSON. Token juga ada di cookie HttpOnly,
// dan aplikasi tidak memakainya dari body, jadi dihapus agar tidak terbaca skrip.
const TOKEN_IN_BODY_PATHS = new Set([
  "/sign-in/email",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/change-password",
]);

// Endpoint verifikasi MFA saat login (menerima opsi `trustDevice`).
const TWO_FACTOR_SIGN_IN_PATHS = new Set([
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/verify-otp",
]);

// BETTER_AUTH_SECRET dan BETTER_AUTH_URL dibaca otomatis dari environment.
export const auth = betterAuth({
  appName: "Swim & Finswimming Club",
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    // Akun dibuat oleh admin, tidak ada pendaftaran publik.
    disableSignUp: true,
    resetPasswordTokenExpiresIn: 60 * 30,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      // Tanpa provider email (production saat ini) reset ditangani admin; jangan melempar 500.
      if (!isEmailEnabled()) return;
      await sendEmail({
        to: user.email,
        subject: "Reset password akun klub",
        text: [
          `Halo ${user.name},`,
          "",
          "Kami menerima permintaan reset password untuk akunmu.",
          `Buka link berikut dalam 30 menit untuk membuat password baru:`,
          url,
          "",
          "Jika kamu tidak meminta reset password, abaikan email ini.",
        ].join("\n"),
      });
    },
  },
  user: {
    additionalFields: {
      status: {
        type: ["ACTIVE", "INACTIVE", "SUSPENDED"],
        required: false,
        defaultValue: "ACTIVE",
        input: false,
      },
      deletedAt: {
        type: "date",
        required: false,
        input: false,
      },
      mustChangePassword: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
    },
  },
  databaseHooks: {
    session: {
      create: {
        // Lapisan kedua di samping `banned`: akun nonaktif / terhapus tidak boleh login.
        before: async (session) => {
          const user = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { status: true, deletedAt: true },
          });
          if (!user || user.status !== "ACTIVE" || user.deletedAt) {
            throw new APIError("FORBIDDEN", {
              code: ACCOUNT_DISABLED_CODE,
              message: "Account is disabled",
            });
          }
        },
        after: async (session) => {
          await prisma.user.update({
            where: { id: session.userId },
            data: { lastLoginAt: new Date() },
          });
        },
      },
    },
    user: {
      update: {
        // Audit perubahan status MFA oleh user sendiri (reset oleh admin dicatat di mfa-service).
        after: async (user, context) => {
          const action =
            context?.path === "/two-factor/verify-totp" && user.twoFactorEnabled
              ? "mfa.enabled"
              : context?.path === "/two-factor/disable"
                ? "mfa.disabled"
                : null;
          if (!action) return;
          await writeAuditLog(prisma, {
            actorUserId: user.id,
            action,
            entityType: "User",
            entityId: user.id,
          });
        },
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // User yang sedang verifikasi MFA saat login (belum punya session penuh).
      const pendingTwoFactorUserId = async () => {
        const cookie = ctx.context.createAuthCookie("two_factor");
        const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
        const pending = identifier
          ? await ctx.context.internalAdapter.findVerificationValue(identifier)
          : null;
        return pending?.value ?? null;
      };

      // Batas login gagal per akun (melengkapi batas per IP): menahan brute force terdistribusi.
      if (ctx.path === "/sign-in/email" && typeof ctx.body?.email === "string") {
        try {
          await assertNotRateLimited("loginFailure", loginAttemptSubject(ctx.body.email));
        } catch {
          throw new APIError("TOO_MANY_REQUESTS", {
            code: "ACCOUNT_TEMPORARILY_LOCKED",
            message: "Too many failed attempts",
          });
        }
      }

      // Tolak kode TOTP yang sudah pernah dipakai dalam rentang validitasnya (replay).
      if (ctx.path === "/two-factor/verify-totp" && typeof ctx.body?.code === "string") {
        const userId = (await getSessionFromCtx(ctx))?.user.id ?? (await pendingTwoFactorUserId());
        if (userId) {
          const used = await ctx.context.internalAdapter.findVerificationValue(
            totpReplayKey(userId, ctx.body.code),
          );
          if (used && new Date(used.expiresAt) > new Date()) {
            throw new APIError("BAD_REQUEST", {
              code: TOTP_CODE_REUSED_CODE,
              message: "This code has already been used",
            });
          }
        }
      }

      // Admin tidak boleh memakai "percayai perangkat ini": opsi diabaikan di server.
      if (TWO_FACTOR_SIGN_IN_PATHS.has(ctx.path) && ctx.body?.trustDevice) {
        const pendingUserId = await pendingTwoFactorUserId();
        const user = pendingUserId
          ? await prisma.user.findUnique({ where: { id: pendingUserId }, select: { role: true } })
          : null;
        if (user?.role === "ADMIN") {
          return { context: { body: { ...ctx.body, trustDevice: false } } };
        }
      }

      // MFA wajib untuk admin: tidak bisa dinonaktifkan sendiri.
      if (ctx.path === "/two-factor/disable") {
        const session = await getSessionFromCtx(ctx);
        if (session?.user.role === "ADMIN") {
          throw new APIError("FORBIDDEN", {
            code: ADMIN_MFA_REQUIRED_CODE,
            message: "Admin cannot disable MFA",
          });
        }
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/email" && typeof ctx.body?.email === "string") {
        const subject = loginAttemptSubject(ctx.body.email);
        if (ctx.context.returned instanceof APIError) {
          // Hanya kegagalan kredensial yang dihitung (bukan 429 / 5xx), agar tidak memperpanjang kunci.
          if (ctx.context.returned.statusCode === 401) {
            await recordRateLimitHit("loginFailure", subject);
          }
        } else {
          await resetRateLimit("loginFailure", subject);
        }
      }

      if (ctx.context.returned instanceof APIError) return;

      // Catat kode TOTP yang berhasil dipakai (login maupun aktivasi MFA).
      if (ctx.path === "/two-factor/verify-totp" && typeof ctx.body?.code === "string") {
        const verifiedUserId = ctx.context.newSession?.user.id ?? ctx.context.session?.user.id;
        if (verifiedUserId) {
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: totpReplayKey(verifiedUserId, ctx.body.code),
            value: "used",
            expiresAt: new Date(Date.now() + TOTP_REPLAY_WINDOW_MS),
          });
        }
      }

      const userId = ctx.context.session?.user.id ?? ctx.context.newSession?.user.id;

      if (ctx.path === "/two-factor/generate-backup-codes" && userId) {
        await writeAuditLog(prisma, {
          actorUserId: userId,
          action: "mfa.backup_codes_regenerated",
          entityType: "User",
          entityId: userId,
        });
      }

      // Password awal dari admin sudah diganti sendiri: kewajiban ganti password selesai.
      if (ctx.path === "/change-password" && userId) {
        await prisma.user.update({ where: { id: userId }, data: { mustChangePassword: false } });
        await writeAuditLog(prisma, {
          actorUserId: userId,
          action: "user.password_changed",
          entityType: "User",
          entityId: userId,
        });
      }

      const returned = ctx.context.returned;
      if (
        TOKEN_IN_BODY_PATHS.has(ctx.path) &&
        returned &&
        typeof returned === "object" &&
        "token" in returned
      ) {
        return ctx.json({ ...returned, token: null });
      }
    }),
  },
  advanced: {
    ipAddress: {
      // IP klien untuk rate limit. Di Vercel kedua header ini ditimpa platform dengan satu IP
      // klien (tidak bisa dipalsukan). x-vercel-forwarded-for tetap benar walau ada proxy lain
      // di depan Vercel. Di luar Vercel, pastikan proxy menimpa header ini (doc/SECURITY.md §9).
      ipAddressHeaders: ["x-vercel-forwarded-for", "x-forwarded-for"],
    },
  },
  rateLimit: {
    enabled: true,
    storage: "database",
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/request-password-reset": { window: 300, max: 3 },
      "/reset-password": { window: 300, max: 5 },
      "/two-factor/*": { window: 300, max: 10 },
    },
  },
  plugins: [
    admin({
      defaultRole: "ATHLETE",
      adminRoles: ["ADMIN"],
      roles: {
        ADMIN: adminAc,
        COACH: userAc,
        ATHLETE: userAc,
      },
    }),
    twoFactor({
      issuer: "Swim & Finswimming Club",
      // "Percayai perangkat ini" berlaku 30 hari (tidak untuk admin, lihat hooks.before).
      trustDeviceMaxAge: 60 * 60 * 24 * 30,
    }),
    // Harus terakhir: meneruskan Set-Cookie dari auth.api di Server Action.
    nextCookies(),
  ],
});
