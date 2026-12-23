import { defineConfig } from "vite-plus";
export default defineConfig({
  test: {
    include: [
      "app/app/auth/sign-in/destination.test.ts",
      "app/app/data/pool.test.ts",
      "app/features/explore/records.test.ts",
      "app/features/explore/navigation.test.ts",
      "app/features/records/actions.test.ts",
      "app/scripts/migrate.test.ts",
      "app/scripts/core-upgrade.test.ts",
      "app/scripts/schema-changes.test.ts",
      "app/scripts/records-import.test.ts",
      "app/scripts/multi-app-shared-db.test.ts",
      "app/scripts/clean-machine.test.ts",
    ],
    fileParallelism: false,
    testTimeout: 120000,
    hookTimeout: 240000,
  },
});
