import { describe, expect, it } from "vitest";

import { safeCallbackUrl } from "./routes";

describe("safeCallbackUrl", () => {
  it("menerima path internal", () => {
    expect(safeCallbackUrl("/admin/users?page=2")).toBe("/admin/users?page=2");
  });

  it.each([null, undefined, "", "admin", "https://evil.com", "//evil.com", "/\\evil.com"])(
    "menolak %j",
    (value) => {
      expect(safeCallbackUrl(value)).toBeNull();
    },
  );

  it("menolak karakter kontrol yang dinormalisasi browser menjadi //", () => {
    expect(safeCallbackUrl("/\t/evil.com")).toBeNull();
    expect(safeCallbackUrl("/\n/evil.com")).toBeNull();
    expect(safeCallbackUrl("/ok\\..\\evil")).toBeNull();
  });
});
