// Shared pure spec-validation primitives used across compositions and modules.
//
// React-free (lives in `packages/engines/format`) so modules such as
// `grouped-grid` can share validation primitives with `@autograph/compositions`
// without pulling the full compositions registry barrel into `@arrusted/ui/grid-advanced`.

export function requireObject(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function requirePlainObject(value: unknown, name: string): Record<string, unknown> {
  const object = requireObject(value, name);
  const proto = Object.getPrototypeOf(object);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${name} must be a plain object`);
  }
  return object;
}

export function rejectUnknownKeys(
  object: Record<string, unknown>,
  allowed: ReadonlySet<string> | readonly string[],
  path: string,
  formatError: (path: string, key: string) => string = (p, k) => `${p}.${k} is not supported`,
): void {
  const allowedSet = allowed instanceof Set ? allowed : new Set(allowed);
  const unknown = Reflect.ownKeys(object).find(
    (key) => typeof key !== "string" || !allowedSet.has(key),
  );
  if (unknown !== undefined) {
    throw new Error(formatError(path, String(unknown)));
  }
}

export function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
}

export function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requireString(value, name);
}

export function requireArray<T>(
  value: unknown,
  name: string,
  map: (item: unknown, index: number) => T,
): T[] {
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array`);
  }
  return value.map(map);
}

export function requireEnum<const T extends string | number>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T {
  if ((allowed as readonly unknown[]).includes(value)) return value as T;
  throw new Error(`${name} must be one of ${allowed.join(", ")}`);
}

export function assertUniqueValues<T extends string | number | boolean>(
  values: readonly T[],
  path: string,
): void {
  const seen = new Set<T>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`${path} must be unique: ${String(value)}`);
    seen.add(value);
  }
}
