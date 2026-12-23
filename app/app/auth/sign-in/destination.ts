/** Keep application return paths separate from provider-managed OAuth redirects. */
export function signInDestination(path: string, origin: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return "/";
  const destination = URL.parse(path, origin);
  return destination?.origin === origin ? path : "/";
}
