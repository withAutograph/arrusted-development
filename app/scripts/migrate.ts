export * from "../../packages/arrusted/arrusted/src/migrate";
import { runMigrateScript } from "../../packages/arrusted/arrusted/src/migrate";

if (import.meta.main) {
  await runMigrateScript();
}
