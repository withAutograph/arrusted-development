import { nextAppConfig } from "arrusted/next";
export default nextAppConfig({
  typedRoutes: false,
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
  serverExternalPackages: ["pg"],
});
