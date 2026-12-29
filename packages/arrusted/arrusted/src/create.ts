import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import { starterFilter, starterSkillFilter } from "./starter-files";

export type CreateAgent = "claude" | "codex" | "cursor";

export type CreateAppOptions = {
  directory: string;
  name: string;
  brief: string;
  agent?: CreateAgent;
  github?: string;
  deploy?: boolean;
  git?: boolean;
  arrustedVersion?: string;
  starterDirectory?: string;
  execFile?: (command: string, args: string[], options: { cwd: string }) => void;
};

export type CreateAppResult = {
  directory: string;
  name: string;
  appId: string;
  packageName: string;
  agent: CreateAgent;
  github?: string;
  deploy: boolean;
  gitInitialized: boolean;
  gitCommitSkipped?: boolean;
  gitCommitCommand?: string;
  githubCreated: boolean;
  nextSteps: string[];
};

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(moduleDir, "../../../..");
const isMonorepoCheckout =
  existsSync(path.join(repoRoot, "Cargo.toml")) &&
  existsSync(path.join(repoRoot, "packages/arrusted/arrusted/package.json"));

const githubRepoPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/u;

const reservedAppRouteIds = new Set([
  "api",
  "auth",
  "data",
  "explore",
  "overview",
  "review",
  "settings",
  "tables",
  "workspace",
]);

export function slugifyAppId(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "");
  if (!cleaned) return "starter";
  const prefixed =
    /^[a-z]/u.test(cleaned) && !reservedAppRouteIds.has(cleaned) ? cleaned : `app_${cleaned}`;
  return prefixed.slice(0, 40).replaceAll(/_+$/gu, "") || "starter";
}

export function slugifyPackageName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  return cleaned.slice(0, 60).replaceAll(/-+$/gu, "") || "arrusted-app";
}

export function isValidGithubRepo(value: string): boolean {
  return githubRepoPattern.test(value) && !value.includes("..");
}

function readPackageVersion(): string {
  for (const rel of ["../package.json", "./package.json"]) {
    const candidate = path.resolve(moduleDir, rel);
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  }
  return "0.4.1";
}

function resolveStarterSources(explicitStarterDir?: string): {
  starterDir: string;
  skillsDir: string;
} {
  if (explicitStarterDir) {
    const resolved = path.resolve(explicitStarterDir);
    const skillsDir = path.join(resolved, ".agents/skills");
    if (!existsSync(resolved) || !existsSync(skillsDir)) {
      throw new Error(`Starter template directory is missing expected files: ${resolved}`);
    }
    return { starterDir: resolved, skillsDir };
  }
  const bundled = path.resolve(moduleDir, "../assets/starter");
  if (existsSync(path.join(bundled, "app")) && existsSync(path.join(bundled, ".agents/skills"))) {
    return { starterDir: bundled, skillsDir: path.join(bundled, ".agents/skills") };
  }
  if (isMonorepoCheckout) {
    const appDir = path.join(repoRoot, "app");
    const skillsDir = path.join(repoRoot, ".agents/skills");
    if (existsSync(path.join(appDir, "app")) && existsSync(skillsDir)) {
      return { starterDir: appDir, skillsDir };
    }
  }
  throw new Error(
    "Could not locate arrusted starter assets. Reinstall arrusted or run `bun run build` in packages/arrusted/arrusted.",
  );
}

// Refresh only files shipped by this version. Never delete extra app files or
// follow a directory link into another project. Plan before writing any files.
export function refreshSkills(root: string) {
  if (!existsSync(path.join(root, "arrusted.app.json"))) {
    throw new Error("Run arrusted skills refresh from the app root containing arrusted.app.json.");
  }
  const { skillsDir } = resolveStarterSources();
  const changes: Array<{ source: string; target: string; replace: boolean }> = [];
  function checkDirectory(dir: string) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory())
      throw new Error(`Expected a directory at ${dir}. Check links before refreshing.`);
    return !!stat;
  }
  function collect(source: string, target: string) {
    checkDirectory(target);
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (!starterSkillFilter(entry.name)) continue;
      const from = path.join(source, entry.name);
      const to = path.join(target, entry.name);
      if (entry.isDirectory()) {
        collect(from, to);
      } else if (entry.isFile()) {
        const old = lstatSync(to, { throwIfNoEntry: false });
        if (old && (!old.isFile() || old.nlink > 1))
          throw new Error(`Cannot replace linked or special file: ${to}`);
        if (old && readFileSync(from).equals(readFileSync(to))) continue;
        changes.push({ source: from, target: to, replace: !!old });
      }
    }
  }

  checkDirectory(path.join(root, ".agents"));
  collect(skillsDir, path.join(root, ".agents/skills"));
  // Some scaffolds have a real copy instead of the usual Claude symlink.
  const claude = path.join(root, ".claude/skills");
  if (
    lstatSync(path.dirname(claude), { throwIfNoEntry: false })?.isDirectory() &&
    lstatSync(claude, { throwIfNoEntry: false })?.isDirectory()
  ) {
    collect(skillsDir, claude);
  }

  let backup: string | undefined;
  for (const { target, replace } of changes) {
    if (!replace) continue;
    if (!backup) {
      const local = path.join(root, ".local");
      if (!checkDirectory(local)) mkdirSync(local);
      backup = mkdtempSync(path.join(local, "arrusted-skills-"));
    }
    const previous = path.join(backup, path.relative(root, target));
    mkdirSync(path.dirname(previous), { recursive: true });
    copyFileSync(target, previous);
  }
  for (const { source, target } of changes) {
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
  return { updated: changes.length, backup };
}

function defaultExecFile(command: string, args: string[], options: { cwd: string }): void {
  const res = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status === 0 && !res.error) {
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    return;
  }
  const detail = (
    res.stderr ||
    res.stdout ||
    res.error?.message ||
    `${command} exited with status ${res.status}`
  ).trim();
  throw new Error(detail);
}

function isMissingGitIdentityError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /author identity unknown|please tell me who you are|unable to auto-detect email address|empty ident name/iu.test(
    message,
  );
}

function shellQuoteArg(value: string): string {
  if (/^[a-zA-Z0-9._/@:-]+$/u.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildStarterPackageJson(packageName: string, arrustedRange: string): string {
  const manifest = {
    name: packageName,
    private: true,
    license: "MIT",
    type: "module",
    scripts: {
      dev: "arrusted compile && next dev",
      build: "arrusted compile && next build",
      start: "next start",
      check: "tsc -p tsconfig.json --noEmit",
      compile: "arrusted compile",
      migrate: "arrusted migrate apply",
      "migrate:undo": "arrusted migrate:undo",
      "migrate:rehearse": "arrusted migrate:rehearse",
      people: "arrusted auth people",
    },
    dependencies: {
      "@better-auth/cimd": "^1.7.30",
      "@better-auth/oauth-provider": "^1.7.30",
      "ag-charts-community": "14.1.0",
      "ag-charts-react": "14.1.0",
      "ag-grid-community": "33.3.0",
      "ag-grid-react": "33.3.0",
      arrusted: arrustedRange,
      "better-auth": "^1.7.30",
      next: "^16.5.1",
      pg: "^8.23.1",
      react: "^19.3.1",
      "react-dom": "^19.3.1",
      "server-only": "0.0.1",
    },
    devDependencies: {
      "@tailwindcss/postcss": "^4.3.5",
      "@types/bun": "^1.3.14",
      "@types/node": "^26.6.12",
      "@types/pg": "^8.23.1",
      "@types/react": "^19.3.3",
      "@types/react-dom": "^19.3.0",
      postcss: "^8.5.35",
      tailwindcss: "^4.3.5",
      typescript: "^7.0.2",
    },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function buildStarterTsConfig(): string {
  const config = {
    compilerOptions: {
      target: "ES2022",
      lib: ["dom", "dom.iterable", "esnext"],
      types: ["node", "bun"],
      allowJs: false,
      skipLibCheck: true,
      strict: true,
      noEmit: true,
      esModuleInterop: true,
      module: "esnext",
      moduleResolution: "bundler",
      resolveJsonModule: true,
      isolatedModules: true,
      jsx: "react-jsx",
      incremental: true,
      plugins: [{ name: "next" }],
      paths: {
        "@/*": ["./*"],
      },
    },
    include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
    exclude: ["node_modules", ".next", ".local"],
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

function buildStarterGitignore(): string {
  return [
    ".DS_Store",
    ".env",
    ".env.*",
    "!.env.example",
    "!.env.migrate.example",
    ".local/",
    ".generated/",
    ".next/",
    "node_modules/",
    "*.tsbuildinfo",
    "",
  ].join("\n");
}

function buildStarterVercelIgnore(): string {
  return [".env", ".env.*", ".local/", ".generated/", ".next/", "node_modules/", ""].join("\n");
}

function buildStarterAppCue(appId: string, label: string): string {
  return [
    "package schema",
    "",
    "manifest: #AppManifest & {",
    `\tapp_id: ${JSON.stringify(appId)}`,
    `\tcustomer_id: ${JSON.stringify(appId)}`,
    '\tversion: "v1"',
    `\tlabel: ${JSON.stringify(label)}`,
    "\tmodels: [{",
    '\t\tid: "note"',
    '\t\tkind: "entity"',
    '\t\tlabel: "Note"',
    "\t\tfields: [",
    '\t\t\t{id: "title", label: "Title", type: "text", required: true},',
    '\t\t\t{id: "body", label: "Body", type: "text"},',
    "\t\t]",
    "\t}]",
    "\tauthorization: {",
    '\t\troles: [{id: "viewer", label: "Viewer"}, {id: "member", label: "Drafter"}, {id: "approver", label: "Approver"}]',
    "\t\tgrants: [",
    '\t\t\tfor level in ["viewer", "member", "approver"] {',
    "\t\t\t\trole: level",
    '\t\t\t\tmodel: "note"',
    '\t\t\t\trecord: {kind: "all"}',
    '\t\t\t\tread_fields: ["$id", "$version", "$effectiveStart", "$effectiveEnd", "$metadata", "title", "body", "$historyActorId", "$historyNotes"]',
    '\t\t\t\tif level == "viewer" {',
    '\t\t\t\t\toperations: ["read", "history"]',
    "\t\t\t\t}",
    '\t\t\t\tif level != "viewer" {',
    '\t\t\t\t\toperations: ["read", "history", "create", "update", "delete"]',
    '\t\t\t\t\twrite_fields: ["title", "body"]',
    '\t\t\t\t\tdraft_only: level == "member"',
    "\t\t\t\t}",
    "\t\t\t},",
    "\t\t]",
    "\t}",
    "}",
    "",
  ].join("\n");
}

function buildAgentsMd(name: string): string {
  return [
    `# ${name} — Agent Guide`,
    "",
    "This app is built on [`arrusted`](https://www.npmjs.com/package/arrusted).",
    "",
    "## Starting a session",
    "",
    "1. Read `BRIEF.md` and `arrusted.app.json` for the app's goal, target agent, and deployment preferences.",
    "2. Follow the canonical skills in `.agents/skills/` (symlinked at `.claude/skills/` for Claude Code):",
    "   - **Design & first build:** `.agents/skills/design-app/SKILL.md`",
    "   - **Add tables, fields, or pages:** `.agents/skills/add-section/SKILL.md`",
    "   - **Add saved CSV mappings or external syncs:** `.agents/skills/add-integration/SKILL.md`",
    "   - **Deploy to Vercel + Neon or undo a migration:** `.agents/skills/deploy/SKILL.md`",
    "3. For version-matched Next.js framework documentation, read `node_modules/next/dist/docs/` after `bun install`.",
    "",
    "## Before writing UI",
    "",
    "Read [.agents/skills/design-app/references/ui-composition.md](.agents/skills/design-app/references/ui-composition.md) and check the installed `arrusted/ui` exports. In your plan, map controls to shared components. Explain any missing primitive in one sentence. Check that mapping again in review.",
    "",
    "## Non-negotiable safety rules",
    "",
    "- **Never print passwords, `BETTER_AUTH_SECRET`, `MIGRATION_DATABASE_URL`, or `NEON_API_KEY` in chat.** Write generated secrets directly into ignored `.env.local` or `.env.migrate`.",
    "- **Keep `MIGRATION_DATABASE_URL` and `NEON_API_KEY` out of `.env.local` and Vercel.** Only `APP_DATABASE_URL` goes into runtime environments.",
    "- **Keep public sign-up closed (`APP_ALLOW_SIGN_UP=false`) before deploying** and provision the owner offline via `bun run people add <email> --org <appId> --role approver`. The temporary password is written to `.local/credentials/`. Tell the owner the file path and never print its contents. For an existing member, verify who controls the account before you change access. A locally registered email alone is unverified. Then use `bun run people set-role <email> --org <appId> --role approver`. Omit --role for teammates who draft changes. Update the grants and map your role IDs in `canvasAccessByRole` in app/data/canvas.ts when replacing Note.",
    "- **Always compile and typecheck** (`bun run compile && bun run check`) before migrating or deploying.",
    "",
  ].join("\n");
}

function buildClaudeMd(): string {
  return "Read and follow `AGENTS.md` and the skills in `.agents/skills/` (also linked at `.claude/skills/`).\n";
}

function buildCursorRule(): string {
  return [
    "---",
    "description: arrusted app architecture, skills, and safety rules",
    "alwaysApply: true",
    "---",
    "",
    "Read `AGENTS.md`, `BRIEF.md`, and `arrusted.app.json` before making changes.",
    "Follow the workflow skills under `.agents/skills/` (`design-app`, `add-section`, `add-integration`, `deploy`).",
    "Never print generated passwords or secrets in chat; keep `MIGRATION_DATABASE_URL` and `NEON_API_KEY` strictly in `.env.migrate`.",
    "",
  ].join("\n");
}

function buildBriefMd(input: {
  name: string;
  appId: string;
  brief: string;
  agent: CreateAgent;
  github?: string;
  deploy: boolean;
}): string {
  return [
    `# ${input.name}`,
    "",
    input.brief.trim(),
    "",
    "## Setup preferences",
    "",
    `- **App ID:** \`${input.appId}\``,
    `- **Coding agent:** \`${input.agent}\``,
    `- **GitHub repo:** ${input.github ? `\`${input.github}\` (private)` : "local only (not pushed yet)"}`,
    `- **Deploy to Vercel + Neon:** ${input.deploy ? "yes (manual `vercel deploy --prod`, no GitHub App install)" : "not yet (local first)"}`,
    "",
    "## Opening prompt for your agent",
    "",
    "> Read `BRIEF.md` and `AGENTS.md`, then follow `.agents/skills/design-app/SKILL.md` to design and build this app.",
    "",
  ].join("\n");
}

function agentLaunchCommand(agent: CreateAgent): string {
  if (agent === "codex") return "codex";
  if (agent === "cursor") return "cursor .";
  return "claude";
}

function buildStarterReadme(name: string, appId: string): string {
  return [
    `# ${name}`,
    "",
    "Built with [`arrusted`](https://www.npmjs.com/package/arrusted).",
    "",
    "## Local setup",
    "",
    "1. Install dependencies:",
    "   ```sh",
    "   bun install",
    "   ```",
    "2. Create a dedicated PostgreSQL database for this app. For example, run `createdb starter` on a local server if you use the example database name.",
    "   Copy `.env.example` to `.env.local` and `.env.migrate.example` to `.env.migrate`, then set:",
    "   - `MIGRATION_DATABASE_URL` in `.env.migrate` (direct PostgreSQL owner URL; never put in `.env.local` or Vercel)",
    "   - `APP_DATABASE_URL` and `BETTER_AUTH_SECRET` (32+ chars) in `.env.local`",
    "   - Optional `APP_TIME_ZONE=America/New_York` for a shared calendar day across browsers and agents. Use the same IANA zone in production. If omitted, browsers use their local day and agents use UTC.",
    "3. Compile the schema, migrate and add yourself as the first approver. Replace the email placeholder below.",
    "   Before granting access, verify who controls any existing account, including a former member's. Local sign-up does not verify email ownership. For a current member, replace `people add` with `people set-role` as shown below. Re-adding a former member keeps the existing password.",
    "   ```sh",
    "   bun run compile",
    "   bun --env-file=.env.local --env-file=.env.migrate run migrate",
    `   bun run people add <owner-email> --org ${appId} --role approver`,
    "   bun run dev",
    "   ```",
    "4. For a new account, open the temporary password file at the path printed by `people add`. Go to `http://localhost:3000/auth/sign-in` and sign in with that email and the new or existing password. The account already exists, so skip **Create an account**. To choose your own password, run this and open the link in the file it names.",
    "   ```sh",
    `   bun run people reset-link <owner-email> --org ${appId}`,
    "   ```",
    "5. Add teammates the same way and share each temporary password privately. Keep `APP_ALLOW_SIGN_UP=false` in production.",
    "   ```sh",
    `   bun run people add <teammate-email> --org ${appId}`,
    "   ```",
    "   Approvers can publish directly and decide drafts. Teammates and local sign-ups default to Drafter (role ID `member`). Use `--role viewer` for read-only access.",
    "",
    "For a current member, use `set-role`. It replaces their whole role list and keeps their password.",
    "",
    "```sh",
    `bun run people set-role <email> --org ${appId} --role approver`,
    "```",
    "",
    "## Try the starter or use your own schema",
    "",
    "After signing in, choose Note from Overview. Open **Add records or import CSV**, enter a record, choose **Save as**, and preview before saving.",
    "",
    'For a new app, replace the sample models and their authorization grants in `schema/app.cue` before the first migration and run `bun run compile && bun run check`. In `app/data/canvas.ts`, map your schema role IDs to Canvas access in `canvasAccessByRole`. For example, `crm_user: "approver"` gives that role approval controls. `APP_KERNEL_ROLE` sets the default assignment only. Overview, Tables, Explore, and record entry use the compiled schema. Customize Explore in `app/(sections)/explore/page.tsx` or remove that directory and its link in `app/workspace/section-shell.tsx`. See `app/(sections)/overview/page.tsx` for a custom page and `.agents/skills/add-section/references/add-page.md` for guidance on building your own.',
    "",
    "## Check writes against a throwaway database",
    "",
    "To exercise your app's own writes without touching your working database, create a unique throwaway database on the same server (reusing your app runtime login) and run the entire rehearsal in one guarded subshell:",
    "",
    "```sh",
    "(",
    "  set -eu",
    '  OWNER_ADMIN_URL="postgresql://<owner>@<host>:<port>/postgres"',
    `  CHECK_DB="${appId.slice(0, 36)}_check_$(date +%s)_$$"`,
    '  createdb --maintenance-db="$OWNER_ADMIN_URL" "$CHECK_DB"',
    `  trap 'dropdb --if-exists --maintenance-db="$OWNER_ADMIN_URL" "$CHECK_DB"' EXIT`,
    "  trap 'exit 130' INT TERM",
    '  export MIGRATION_DATABASE_URL="postgresql://<owner>@<host>:<port>/$CHECK_DB"',
    '  export APP_DATABASE_URL="postgresql://<runtime>@<host>:<port>/$CHECK_DB"',
    "  export AUTH_DATABASE_URL=",
    "  export NEON_API_KEY= NEON_PROJECT_ID= NEON_BRANCH_ID=",
    "  bun run migrate",
    `  bun run people add tester@example.com --org ${appId} --role approver`,
    "  export MIGRATION_DATABASE_URL= # empty export keeps .env.local from reloading",
    "  bun run dev # or run your write/action check inside this subshell",
    ")",
    "```",
    "",
    `Because \`set -eu\` runs \`createdb --maintenance-db="$OWNER_ADMIN_URL" "$CHECK_DB"\` before registering the \`EXIT\` cleanup trap or running writes, a failed \`createdb\` aborts immediately without touching or dropping any pre-existing database. Pass your owner/admin connection as \`OWNER_ADMIN_URL\` (never the restricted runtime login) so \`createdb\` and \`dropdb\` target the intended server on both local PostgreSQL and Neon. Keeping the rehearsal inside one subshell preserves \`APP_DATABASE_URL\`, \`AUTH_DATABASE_URL=\`, and cleared Neon settings across \`migrate\`, \`people add\`, and your app or write-check commands so \`.env.local\` cannot redirect later writes to your working database (if you use a dedicated auth login, export \`AUTH_DATABASE_URL\` pointed at \`$CHECK_DB\` instead). Clearing \`export MIGRATION_DATABASE_URL=\` after \`migrate\` (rather than \`unset\`) keeps Bun and Next.js from reloading any URL from \`.env.local\`. \`people add\` includes the database name and hash in the \`.local/credentials/\` filename, so your working database's password file is preserved.`,
    "",
    "## Agent workflows",
    "",
    "The starter uses `createSingleOrganizationAuth` from `arrusted/auth/agent` in `app/data/auth.ts` for browser sign-in and connected-agent grants. For a sign-in-only app, use `createAppAuth` from `arrusted/auth/server`.",
    "",
    "See `AGENTS.md`, `BRIEF.md`, and `.agents/skills/` (`design-app`, `add-section`, `add-integration`, `deploy`).",
    "After upgrading Arrusted, run `bunx arrusted skills refresh` here to update the bundled skills. Review the diff and reapply local edits from the backup path it prints.",
    "",
  ].join("\n");
}

function shellQuotePath(value: string): string {
  if (/^[a-zA-Z0-9._/@:-]+$/u.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function replaceInFile(filePath: string, replacements: ReadonlyArray<[string, string]>): void {
  if (!existsSync(filePath)) return;
  let content = readFileSync(filePath, "utf8");
  for (const [target, replacement] of replacements) {
    content = content.replaceAll(target, () => replacement);
  }
  writeFileSync(filePath, content, "utf8");
}

function personalizeStarterRoutesAndIdentity(targetDir: string, appId: string, name: string): void {
  if (appId !== "starter") {
    for (const relDir of [
      "app/(sections)/starter",
      "app/.well-known/oauth-protected-resource/starter",
      "app/starter",
    ]) {
      const from = path.join(targetDir, relDir);
      if (existsSync(from)) {
        const to = path.join(path.dirname(from), appId);
        renameSync(from, to);
      }
    }
  }

  replaceInFile(path.join(targetDir, "app/data/auth.ts"), [
    ['export const appId = "starter";', `export const appId = ${JSON.stringify(appId)};`],
    [
      'export const organizationId = "starter";',
      `export const organizationId = ${JSON.stringify(appId)};`,
    ],
    ['name: "Starter",', `name: ${JSON.stringify(name)},`],
  ]);
  replaceInFile(path.join(targetDir, "app/data/canvas.ts"), [
    ['title: "Starter canvas",', `title: ${JSON.stringify(`${name} canvas`)},`],
  ]);
  replaceInFile(path.join(targetDir, "app/layout.tsx"), [
    ['title: "Starter",', `title: ${JSON.stringify(name)},`],
  ]);
  replaceInFile(path.join(targetDir, "app/workspace/section-shell.tsx"), [
    ["<strong>Starter</strong>", `<strong>{${JSON.stringify(name)}}</strong>`],
  ]);
  replaceInFile(path.join(targetDir, "app/(sections)/page.tsx"), [
    ["`/starter/${session.id}`", `\`/${appId}/\${session.id}\``],
  ]);
  replaceInFile(path.join(targetDir, "app/workspace/canvas.tsx"), [
    ["`/starter/${id}`", `\`/${appId}/\${id}\``],
  ]);
  replaceInFile(path.join(targetDir, "app/workspace/new-session.tsx"), [
    ["`/starter/${result.value.sessionId}`", `\`/${appId}/\${result.value.sessionId}\``],
  ]);
  replaceInFile(path.join(targetDir, `app/${appId}/api/canvas/route.ts`), [
    ['"/starter/api/canvas"', JSON.stringify(`/${appId}/api/canvas`)],
  ]);
  replaceInFile(path.join(targetDir, `app/${appId}/api/canvas/events/route.ts`), [
    ['"/starter/api/canvas/events"', JSON.stringify(`/${appId}/api/canvas/events`)],
  ]);
}

export function createApp(options: CreateAppOptions): CreateAppResult {
  const name = options.name.trim();
  if (!name) throw new Error("App name is required.");
  const brief = options.brief.trim();
  if (!brief) throw new Error("A short plain-English brief is required.");
  const agent: CreateAgent = options.agent ?? "claude";
  if (agent !== "claude" && agent !== "codex" && agent !== "cursor") {
    throw new Error(`Invalid agent "${String(agent)}". Expected "claude", "codex", or "cursor".`);
  }
  const github = options.github?.trim() || undefined;
  if (github && !isValidGithubRepo(github)) {
    throw new Error(`Invalid GitHub repository "${github}". Expected "owner/repo".`);
  }
  const git = options.git ?? true;
  if (github && !git) {
    throw new Error("--github requires git initialization (cannot be combined with --no-git).");
  }
  const deploy = options.deploy ?? true;

  const { starterDir, skillsDir } = resolveStarterSources(options.starterDirectory);

  const targetDir = path.resolve(options.directory);
  if (existsSync(targetDir)) {
    const stat = lstatSync(targetDir);
    if (!stat.isDirectory()) {
      throw new Error(`Target path exists and is not a directory: ${targetDir}`);
    }
    if (readdirSync(targetDir).length > 0) {
      throw new Error(`Target directory is not empty: ${targetDir}`);
    }
  } else {
    mkdirSync(targetDir, { recursive: true });
  }
  cpSync(path.join(starterDir, "app"), path.join(targetDir, "app"), {
    recursive: true,
    filter: starterFilter,
  });
  if (existsSync(path.join(starterDir, "features"))) {
    cpSync(path.join(starterDir, "features"), path.join(targetDir, "features"), {
      recursive: true,
      filter: starterFilter,
    });
  }
  cpSync(path.join(starterDir, "schema"), path.join(targetDir, "schema"), { recursive: true });
  for (const file of [
    "next.config.ts",
    "postcss.config.mjs",
    ".env.example",
    ".env.migrate.example",
  ]) {
    const sourceFile = path.join(starterDir, file);
    if (existsSync(sourceFile)) {
      cpSync(sourceFile, path.join(targetDir, file));
    }
  }

  // Copy canonical agent-neutral skills into `.agents/skills` and expose `.claude/skills` symlink.
  const targetSkillsDir = path.join(targetDir, ".agents/skills");
  mkdirSync(path.dirname(targetSkillsDir), { recursive: true });
  cpSync(skillsDir, targetSkillsDir, { recursive: true, filter: starterSkillFilter });

  const claudeDir = path.join(targetDir, ".claude");
  mkdirSync(claudeDir, { recursive: true });
  const claudeSkillsLink = path.join(claudeDir, "skills");
  try {
    symlinkSync("../.agents/skills", claudeSkillsLink, "dir");
  } catch {
    // Fallback when symlinks are unavailable (e.g., restricted Windows environments).
    cpSync(targetSkillsDir, claudeSkillsLink, { recursive: true });
  }

  const appId = slugifyAppId(name);
  const packageName = slugifyPackageName(name);
  const arrustedRange = options.arrustedVersion ?? `^${readPackageVersion()}`;

  personalizeStarterRoutesAndIdentity(targetDir, appId, name);
  writeFileSync(path.join(targetDir, "schema/app.cue"), buildStarterAppCue(appId, name), "utf8");
  writeFileSync(
    path.join(targetDir, "package.json"),
    buildStarterPackageJson(packageName, arrustedRange),
    "utf8",
  );
  writeFileSync(path.join(targetDir, "tsconfig.json"), buildStarterTsConfig(), "utf8");
  writeFileSync(path.join(targetDir, ".gitignore"), buildStarterGitignore(), "utf8");
  writeFileSync(path.join(targetDir, ".vercelignore"), buildStarterVercelIgnore(), "utf8");
  writeFileSync(path.join(targetDir, "README.md"), buildStarterReadme(name, appId), "utf8");
  writeFileSync(path.join(targetDir, "AGENTS.md"), buildAgentsMd(name), "utf8");
  writeFileSync(path.join(targetDir, "CLAUDE.md"), buildClaudeMd(), "utf8");

  mkdirSync(path.join(targetDir, ".cursor/rules"), { recursive: true });
  writeFileSync(path.join(targetDir, ".cursor/rules/arrusted.mdc"), buildCursorRule(), "utf8");

  const configPayload = {
    name,
    appId,
    brief,
    agent,
    ...(github ? { github } : {}),
    deploy,
    createdAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(targetDir, "arrusted.app.json"),
    `${JSON.stringify(configPayload, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    path.join(targetDir, "BRIEF.md"),
    buildBriefMd({ name, appId, brief, agent, github, deploy }),
    "utf8",
  );

  const exec = options.execFile ?? defaultExecFile;
  const relDir = path.relative(process.cwd(), targetDir) || ".";
  let gitInitialized = false;
  let gitCommitSkipped = false;
  let gitCommitCommand: string | undefined;
  let githubCreated = false;

  if (git) {
    try {
      exec("git", ["init"], { cwd: targetDir });
      exec("git", ["add", "-A"], { cwd: targetDir });
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `App files were created in ${targetDir}, but git initialization/commit failed (${detail}). Configure git user.name/user.email if needed, then run git add/commit inside ${shellQuotePath(targetDir)}.`,
      );
    }

    const commitMsg = `chore: scaffold ${name} with arrusted create`;
    try {
      exec("git", ["commit", "-m", commitMsg], { cwd: targetDir });
      gitInitialized = true;
    } catch (error: unknown) {
      if (isMissingGitIdentityError(error)) {
        if (github) {
          throw new Error(
            `App files were created and staged in ${targetDir}, but the initial git commit was skipped because git user.name/user.email is not configured, so GitHub repository ${github} was not created. Configure git user.name and user.email, then run git commit -m ${shellQuoteArg(commitMsg)} and gh repo create ${shellQuoteArg(github)} --private --source=. --remote=origin --push inside ${shellQuotePath(targetDir)}.`,
          );
        }
        gitInitialized = true;
        gitCommitSkipped = true;
        gitCommitCommand = `git -C ${shellQuotePath(relDir)} commit -m ${shellQuoteArg(commitMsg)}`;
      } else {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(
          `App files were created in ${targetDir}, but git initialization/commit failed (${detail}). Configure git user.name/user.email if needed, then run git add/commit inside ${shellQuotePath(targetDir)}.`,
        );
      }
    }

    if (github) {
      try {
        exec(
          "gh",
          ["repo", "create", github, "--private", "--source=.", "--remote=origin", "--push"],
          {
            cwd: targetDir,
          },
        );
        githubCreated = true;
      } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(
          `App files and initial git commit were created in ${targetDir}, but \`gh repo create ${github}\` failed (${detail}). Run \`gh auth login\` or choose a free repo name, then push from ${shellQuotePath(targetDir)}.`,
        );
      }
    }
  }

  const nextSteps = [
    `cd ${shellQuotePath(relDir)}`,
    "bun install",
    `${agentLaunchCommand(agent)}  # then ask: "Read BRIEF.md and AGENTS.md, then follow .agents/skills/design-app/SKILL.md to design and build this app."`,
  ];

  return {
    directory: targetDir,
    name,
    appId,
    packageName,
    agent,
    ...(github ? { github } : {}),
    deploy,
    gitInitialized,
    ...(gitCommitSkipped ? { gitCommitSkipped: true, gitCommitCommand } : {}),
    githubCreated,
    nextSteps,
  };
}

export async function runCreateCli(argv: string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "Usage:",
        "  arrusted create [dir] [options]",
        "",
        "Options:",
        "  --name <name>              Human-readable app name",
        "  --brief <text>             Plain-English description of what the app does",
        "  --agent <claude|codex|cursor>  Coding agent to configure (default: claude)",
        "  --github <owner/repo>      Create and push a private GitHub repo via `gh` CLI",
        "  --deploy <yes|no>          Plan to deploy to Vercel + Neon (default: yes)",
        "  --no-git                   Skip `git init` and initial commit",
      ].join("\n"),
    );
    return;
  }

  let positionalDir: string | undefined;
  let name: string | undefined;
  let brief: string | undefined;
  let agent: CreateAgent | undefined;
  let github: string | undefined;
  let deploy: boolean | undefined;
  let git = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    if (arg === "--no-git") {
      git = false;
    } else if (
      arg === "--name" ||
      arg === "--brief" ||
      arg === "--agent" ||
      arg === "--github" ||
      arg === "--deploy"
    ) {
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${arg}.`);
      }
      i += 1;
      if (arg === "--name") name = next;
      else if (arg === "--brief") brief = next;
      else if (arg === "--agent") {
        if (next !== "claude" && next !== "codex" && next !== "cursor") {
          throw new Error(`Invalid --agent "${next}". Expected "claude", "codex", or "cursor".`);
        }
        agent = next;
      } else if (arg === "--github") {
        github = next;
      } else if (arg === "--deploy") {
        const lower = next.toLowerCase();
        if (lower === "yes" || lower === "true") deploy = true;
        else if (lower === "no" || lower === "false") deploy = false;
        else throw new Error(`Invalid --deploy "${next}". Expected "yes" or "no".`);
      }
    } else if (!arg.startsWith("--") && !positionalDir) {
      positionalDir = arg;
    } else {
      throw new Error(`Unknown create option: ${arg}`);
    }
  }

  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (interactive && (!name || !brief)) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!name) {
        const defaultName = positionalDir ? path.basename(path.resolve(positionalDir)) : "My App";
        const answer = (await rl.question(`App name (${defaultName}): `)).trim();
        name = answer || defaultName;
      }
      if (!brief) {
        brief = (await rl.question("What should this app track and do? ")).trim();
      }
      if (!agent) {
        const answer = (await rl.question("Coding agent [claude/codex/cursor] (claude): "))
          .trim()
          .toLowerCase();
        if (!answer) agent = "claude";
        else if (answer === "claude" || answer === "codex" || answer === "cursor") agent = answer;
        else throw new Error(`Invalid agent "${answer}". Expected "claude", "codex", or "cursor".`);
      }
      if (github === undefined && git) {
        const answer = (
          await rl.question("Private GitHub repo via `gh` (owner/repo, or blank to skip): ")
        ).trim();
        if (answer) github = answer;
      }
      if (deploy === undefined) {
        const answer = (await rl.question("Deploy to Vercel + Neon? [Y/n]: ")).trim().toLowerCase();
        deploy = answer !== "n" && answer !== "no";
      }
    } finally {
      rl.close();
    }
  }

  const resolvedName =
    name?.trim() || (positionalDir ? path.basename(path.resolve(positionalDir)) : "");
  if (!resolvedName) {
    throw new Error("Specify an app name with --name <name> (or run interactively in a terminal).");
  }
  if (!brief?.trim()) {
    throw new Error(
      "Specify an app brief with --brief <text> (or run interactively in a terminal).",
    );
  }
  const directory = positionalDir
    ? path.resolve(process.cwd(), positionalDir)
    : path.resolve(process.cwd(), slugifyPackageName(resolvedName));

  const result = createApp({
    directory,
    name: resolvedName,
    brief,
    agent: agent ?? "claude",
    ...(github ? { github } : {}),
    deploy: deploy ?? true,
    git,
  });

  console.log(`\nCreated ${result.name} in ${result.directory}`);
  if (result.gitCommitSkipped) {
    console.log(
      "\nInitial git commit was skipped because git user.name/user.email is not configured. Configure git identity and run:",
    );
    if (result.gitCommitCommand) {
      console.log(`  ${result.gitCommitCommand}`);
    }
  }
  if (result.githubCreated && result.github) {
    console.log(`Pushed private repository: https://github.com/${result.github}`);
  }
  console.log("\nNext steps:");
  for (const step of result.nextSteps) {
    console.log(`  ${step}`);
  }
}
