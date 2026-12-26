import "server-only";
import { ResilientPool } from "./pool";
import {
  canvasFrameOrigins,
  createSingleOrganizationAuth,
  readCanvasFrameOrigins,
} from "arrusted/auth/agent";

export const appId = "starter";
export const organizationId = "starter";
export function isSignUpAllowed(): boolean {
  return process.env.APP_ALLOW_SIGN_UP === "true";
}
export function requiredEnv(name: string, fallback?: string) {
  const primary = process.env[name];
  if (primary?.trim()) return primary;
  const secondary = fallback ? process.env[fallback] : undefined;
  if (secondary?.trim()) return secondary;
  throw new Error(`Configure ${name} before starting the app.`);
}
let instance: ReturnType<typeof createSingleOrganizationAuth> | undefined;
export function getIdentity() {
  const authSchema = process.env.AUTH_SCHEMA?.trim() || undefined;
  return (instance ??= createSingleOrganizationAuth({
    database: new ResilientPool({
      connectionString: requiredEnv("AUTH_DATABASE_URL", "APP_DATABASE_URL"),
      ...(authSchema ? { searchPath: authSchema } : {}),
      max: 5,
    }),
    ...(authSchema ? { authSchema } : {}),
    origin: requiredEnv("BETTER_AUTH_URL"),
    secret: requiredEnv("BETTER_AUTH_SECRET"),
    appId,
    organizationId,
    name: "Starter",
    allowSignUp: isSignUpAllowed(),
  }));
}
export function frameOrigins() {
  return canvasFrameOrigins({
    publicOrigin: requiredEnv("BETTER_AUTH_URL"),
    appIds: [appId],
    configured: readCanvasFrameOrigins(),
  });
}
