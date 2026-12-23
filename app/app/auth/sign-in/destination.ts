/** Keep application return paths separate from provider-managed OAuth redirects. */
export function signInDestination(path: string, origin: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return "/";
  try {
    return new URL(path, origin).origin === origin ? path : "/";
  } catch {
    return "/";
  }
}
