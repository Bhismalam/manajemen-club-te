import type { UserRole } from "@/generated/prisma/enums";

export const LOGIN_PATH = "/login";
export const DASHBOARD_PATH = "/dashboard";
export const TWO_FACTOR_PATH = "/login/two-factor";
export const SECURITY_SETTINGS_PATH = "/settings/security";
export const MFA_SETUP_PATH = "/settings/security/mfa-setup";
export const CHANGE_PASSWORD_PATH = "/settings/change-password";

const ROLE_HOME: Record<UserRole, string> = {
  ADMIN: "/admin",
  COACH: "/coach",
  ATHLETE: "/athlete",
};

export function dashboardPathFor(role: UserRole): string {
  return ROLE_HOME[role];
}

// Cegah open redirect: hanya path internal ("/..."), bukan "//host" atau "/\host".
export function safeCallbackUrl(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return null;
  }
  // Browser membuang tab/newline di URL: "/\t/evil.com" menjadi "//evil.com".
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return null;
  return value;
}
