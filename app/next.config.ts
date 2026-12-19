import { nextAppConfig } from "arrusted/next";
export default nextAppConfig({
  typedRoutes: false,
  serverExternalPackages: ["pg"],
});
