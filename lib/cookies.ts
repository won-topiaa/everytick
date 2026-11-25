/** Cookie values supplied by older clients can contain invalid percent escapes. */
export function readCookie(req: Request, name: string): string {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const cookie = part.trim();
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator) !== name) continue;
    try { return decodeURIComponent(cookie.slice(separator + 1)); }
    catch { return ""; }
  }
  return "";
}
