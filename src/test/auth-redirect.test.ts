import { describe, expect, it } from "vitest";
import { safeAuthRedirect } from "@/lib/auth-redirect";

const origin = "https://funnel-flock-sales-hub.lovable.app";

describe("Post-login destinations", () => {
  it("preserves the intended app page", () => {
    expect(safeAuthRedirect("/contatos?lista=1", origin)).toBe("/contatos?lista=1");
  });
  it("rejects external URLs", () => {
    expect(safeAuthRedirect("https://example.com", origin)).toBe("/cockpit");
  });
  it("rejects protocol-relative external URLs", () => {
    expect(safeAuthRedirect("//example.com", origin)).toBe("/cockpit");
  });
  it("prevents login loops", () => {
    expect(safeAuthRedirect("/auth?redirect=/auth", origin)).toBe("/cockpit");
  });
  it("defaults to the cockpit", () => {
    expect(safeAuthRedirect(null, origin)).toBe("/cockpit");
  });
});