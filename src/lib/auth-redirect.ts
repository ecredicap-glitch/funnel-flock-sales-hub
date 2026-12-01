export const POST_AUTH_KEY = "zappilot-post-auth";

/** Resolve only same-origin app destinations after the session is available. */
export function safeAuthRedirect(value: string | null | undefined, origin: string): string {
  if (!value) return "/cockpit";
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.pathname === "/" || url.pathname.startsWith("/auth")) return "/cockpit";
    return url.pathname + url.search;
  } catch {
    return "/cockpit";
  }
}