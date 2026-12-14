import { connection } from "next/server";
import { agentResourceMetadata } from "arrusted/auth/agent";
import { appId, requiredEnv } from "../../../../../data/auth";
export async function GET() {
  await connection();
  return Response.json(agentResourceMetadata(requiredEnv("BETTER_AUTH_URL"), appId));
}
