import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { Pool, type PoolClient } from "pg";
import {
  encodeDatabaseForCredentialFilename,
  encodeEmailForCredentialFilename,
  runAuthCli,
  writeGeneratedPasswordFile,
} from "../src/auth/cli";
import {
  addPerson,
  createAppAuth,
  createPasswordResetLink,
  removePerson,
  resetPersonPassword,
  setPersonRoles,
} from "../src/auth/index";

function createFakePool(options?: {
  existingAccountId?: string;
  existingMemberId?: string;
  existingUser?: boolean;
  deleteMemberCount?: number;
  updateMemberCount?: number;
}) {
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      queries.push({ sql, values });
      if (sql.includes('insert into "user"')) {
        return { rows: [{ id: "user-123" }], rowCount: 1 };
      }
      if (sql.includes('select "id" from "account"') && options?.existingAccountId) {
        return { rows: [{ id: options.existingAccountId }], rowCount: 1 };
      }
      if (sql.includes('select "id" from "member"') && options?.existingMemberId) {
        return { rows: [{ id: options.existingMemberId }], rowCount: 1 };
      }
      if (sql.includes('delete from "member"')) {
        return { rows: [], rowCount: options?.deleteMemberCount ?? 1 };
      }
      if (sql.includes('update "member"')) {
        return { rows: [], rowCount: options?.updateMemberCount ?? 1 };
      }
      if (sql.includes('select "id" from "user"')) {
        if (options?.existingUser === false) return { rows: [], rowCount: 0 };
        return { rows: [{ id: "user-123" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    on: () => {},
    removeListener: () => {},
    release: () => {},
  } as unknown as PoolClient;

  const pool = {
    connect: async () => client,
    query: async (sql: string, values?: unknown[]) => client.query(sql, values),
  } as unknown as Pool;

  return { pool, queries };
}

describe("arrusted/auth server & people helpers", () => {
  test("createAppAuth defaults allowSignUp to false and validates secret + authSchema", () => {
    const { pool } = createFakePool();
    const instance = createAppAuth({
      database: pool,
      authSchema: "auth_crm",
      origin: "http://localhost:3000",
      secret: "0123456789abcdef0123456789abcdef", // gitleaks:allow
      appId: "acme-crm",
      organizationId: "acme",
      name: "Acme CRM",
    });
    expect(instance.allowSignUp).toBe(false);

    expect(() =>
      createAppAuth({
        database: pool,
        authSchema: "invalid_schema",
        origin: "http://localhost:3000",
        secret: "0123456789abcdef0123456789abcdef", // gitleaks:allow
        appId: "acme-crm",
        organizationId: "acme",
        name: "Acme CRM",
      }),
    ).toThrow(/Auth schema/);
  });

  test("addPerson scopes transactions to authSchema and hashes credentials", async () => {
    const { pool, queries } = createFakePool();
    const result = await addPerson({
      database: pool,
      authSchema: "auth_crm",
      organizationId: "acme",
      email: "Alice@Acme.test",
      name: "Alice",
    });

    expect(result.email).toBe("alice@acme.test");
    expect(result.userId).toBe("user-123");
    expect(result.createdMembership).toBe(true);
    expect(result.generatedPassword).toBeTruthy();
    expect(queries.some((q) => q.sql.includes("set_config('search_path'"))).toBe(true);
    const userUpsert = queries.find((q) => q.sql.includes('insert into "user"'));
    expect(userUpsert?.values?.[3]).toBe(true);
    expect(queries.some((q) => q.sql.includes('insert into "account"'))).toBe(true);
    const memberInsert = queries.find((q) => q.sql.includes('insert into "member"'));
    expect(memberInsert?.sql).toContain("'member'");
    expect(memberInsert?.sql).not.toContain("arrusted_roles");

    const { pool: poolNoName, queries: queriesNoName } = createFakePool({
      existingAccountId: "acct-existing",
      existingMemberId: "member-existing",
    });
    const reAdded = await addPerson({
      database: poolNoName,
      authSchema: "auth_crm",
      organizationId: "acme",
      email: "alice@acme.test",
    });
    const noNameUpsert = queriesNoName.find((q) => q.sql.includes('insert into "user"'));
    expect(noNameUpsert?.values?.[3]).toBe(false);
    expect(reAdded.createdMembership).toBe(false);
    expect(reAdded.generatedPassword).toBeUndefined();
    expect(queriesNoName.some((q) => q.sql.includes('update "account"'))).toBe(false);
    expect(queriesNoName.some((q) => q.sql.includes('insert into "account"'))).toBe(false);

    const { pool: poolExplicitReset, queries: queriesExplicitReset } = createFakePool({
      existingAccountId: "acct-existing",
    });
    await addPerson({
      database: poolExplicitReset,
      authSchema: "auth_crm",
      organizationId: "acme",
      email: "alice@acme.test",
      password: "NewPassword123!",
    });
    expect(queriesExplicitReset.some((q) => q.sql.includes('update "account"'))).toBe(true);

    const { pool: poolTooLong, queries: queriesTooLong } = createFakePool();
    await expect(
      addPerson({
        database: poolTooLong,
        authSchema: "auth_crm",
        organizationId: "acme",
        email: "alice@acme.test",
        password: "a".repeat(129),
      }),
    ).rejects.toThrow(/at most 128 characters/);
    expect(queriesTooLong).toHaveLength(0);
  });

  test("addPerson assigns explicit data roles only on a new membership", async () => {
    const { pool, queries } = createFakePool();
    const person = { authSchema: "auth_crm", organizationId: "acme", email: "alice@acme.test" };
    const roles = ["drafter", "approver"];
    await addPerson({ ...person, database: pool, roles });

    const memberInsert = queries.find((query) => query.sql.includes('insert into "member"'));
    expect(memberInsert?.sql).toContain("arrusted_roles");
    expect(memberInsert?.sql).toContain("'member'");
    expect(memberInsert?.values).toEqual([expect.any(String), "acme", "user-123", roles]);
    expect(queries.at(-1)?.sql).toBe("COMMIT");

    const existing = createFakePool({ existingMemberId: "member-existing" });
    await expect(addPerson({ ...person, database: existing.pool, roles })).rejects.toThrow(
      /Use 'people set-role'/,
    );
    expect(existing.queries.some(({ sql }) => sql.includes('insert into "member"'))).toBe(false);
    expect(existing.queries.at(-1)?.sql).toBe("ROLLBACK");
  });

  test("setPersonRoles replaces the data roles of an existing scoped member", async () => {
    const { pool, queries } = createFakePool();
    const person = { authSchema: "auth_crm", organizationId: "acme", email: "Alice@Acme.test" };
    await expect(
      setPersonRoles({ ...person, database: pool, roles: ["drafter"] }),
    ).resolves.toEqual({
      email: "alice@acme.test",
      organizationId: "acme",
      roles: ["drafter"],
    });
    const memberUpdate = queries.find(({ sql }) => sql.includes('update "member"'));
    expect(memberUpdate?.sql).toContain("set arrusted_roles = $3::text[]");
    expect(memberUpdate?.sql).toContain('where "organizationId" = $1');
    expect(memberUpdate?.values).toEqual(["acme", "alice@acme.test", ["drafter"]]);
    expect(queries.some(({ sql }) => sql.includes("set_config('search_path'"))).toBe(true);

    const missing = createFakePool({ updateMemberCount: 0 });
    await expect(
      setPersonRoles({ ...person, database: missing.pool, roles: ["approver"] }),
    ).rejects.toThrow(/No active member found/);
    await expect(setPersonRoles({ ...person, database: pool, roles: [] })).rejects.toThrow(
      /one or more data role IDs/,
    );
  });

  test("people CLI only accepts --role for role assignment commands", async () => {
    await expect(runAuthCli(["people", "set-role", "alice@acme.test"])).rejects.toThrow(
      /requires at least one --role/,
    );
    await expect(
      runAuthCli(["people", "remove", "alice@acme.test", "--role", "drafter"]),
    ).rejects.toThrow(/--role is only valid/);
    await expect(runAuthCli(["people", "add", "alice@acme.test", "--role"])).rejects.toThrow(
      /Missing value for option --role/,
    );
  });

  test("removePerson deletes member and active sessions inside authSchema", async () => {
    const { pool, queries } = createFakePool();
    const removed = await removePerson({
      database: pool,
      authSchema: "auth_crm",
      organizationId: "acme",
      email: "alice@acme.test",
    });

    expect(removed).toEqual({ removed: true, userId: "user-123" });
    expect(queries.some((q) => q.sql.includes('delete from "member"'))).toBe(true);
    expect(queries.some((q) => q.sql.includes('delete from "session"'))).toBe(true);

    const { pool: nonMemberPool, queries: nonMemberQueries } = createFakePool({
      deleteMemberCount: 0,
    });
    const notRemoved = await removePerson({
      database: nonMemberPool,
      authSchema: "auth_crm",
      organizationId: "other-org",
      email: "alice@acme.test",
    });
    expect(notRemoved).toEqual({ removed: false, userId: "user-123" });
    expect(nonMemberQueries.some((q) => q.sql.includes('delete from "session"'))).toBe(false);
  });

  test("resetPersonPassword rotates credentials and revokes sessions only for active members", async () => {
    const { pool: activePool, queries: activeQueries } = createFakePool({
      existingAccountId: "acct-existing",
      existingMemberId: "member-existing",
    });
    let callbackSecret: string | undefined;
    const reset = await resetPersonPassword({
      database: activePool,
      authSchema: "auth_crm",
      organizationId: "acme",
      email: "Alice@Acme.test",
      onGeneratedPassword: (secret) => {
        callbackSecret = secret;
      },
    });
    expect(reset.email).toBe("alice@acme.test");
    expect(reset.userId).toBe("user-123");
    expect(reset.generatedPassword).toBeTruthy();
    expect(callbackSecret).toBe(reset.generatedPassword);
    expect(activeQueries.some((q) => q.sql.includes('update "account"'))).toBe(true);
    expect(activeQueries.some((q) => q.sql.includes('delete from "session"'))).toBe(true);
    expect(activeQueries.some((q) => q.sql === "COMMIT")).toBe(true);

    // Non-member or unknown user is refused without creating user/member/account
    const { pool: removedPool, queries: removedQueries } = createFakePool({
      existingAccountId: "acct-existing",
    });
    await expect(
      resetPersonPassword({
        database: removedPool,
        authSchema: "auth_crm",
        organizationId: "acme",
        email: "removed@acme.test",
      }),
    ).rejects.toThrow(/No active member found/);
    expect(removedQueries.some((q) => q.sql.includes('update "account"'))).toBe(false);
    expect(removedQueries.some((q) => q.sql === "ROLLBACK")).toBe(true);

    const { pool: missingUserPool, queries: missingUserQueries } = createFakePool({
      existingUser: false,
    });
    await expect(
      resetPersonPassword({
        database: missingUserPool,
        authSchema: "auth_crm",
        organizationId: "acme",
        email: "nobody@acme.test",
      }),
    ).rejects.toThrow(/No active member found/);
    expect(missingUserQueries.some((q) => q.sql.includes('insert into "user"'))).toBe(false);

    // File write failure rolls back the password update and session deletion
    const { pool: rollbackPool, queries: rollbackQueries } = createFakePool({
      existingAccountId: "acct-existing",
      existingMemberId: "member-existing",
    });
    await expect(
      resetPersonPassword({
        database: rollbackPool,
        authSchema: "auth_crm",
        organizationId: "acme",
        email: "alice@acme.test",
        onGeneratedPassword: () => {
          throw new Error("disk full");
        },
      }),
    ).rejects.toThrow(/disk full/);
    expect(rollbackQueries.some((q) => q.sql === "COMMIT")).toBe(false);
    expect(rollbackQueries.some((q) => q.sql === "ROLLBACK")).toBe(true);

    await expect(
      runAuthCli(["people", "reset-password", "alice@acme.test", "--name", "Alice"]),
    ).rejects.toThrow(/--name is only valid with 'people add'/);
    await expect(
      runAuthCli(["people", "reset-password", "alice@acme.test", "--password", "Secret1234!"]),
    ).rejects.toThrow(/Unknown option: --password/);
  });

  test("writeGeneratedPasswordFile scopes filenames by authSchema, writes .local/.gitignore, allows symlinked cwd parents, refuses symlinks inside .local, and CLI rejects --password/--password-file", async () => {
    const outer = mkdtempSync(path.join(tmpdir(), "arrusted-auth-cred-"));
    try {
      const realProjectRoot = path.join(outer, "real-project");
      mkdirSync(realProjectRoot, { recursive: true });
      const symlinkedCwd = path.join(outer, "linked-project");
      symlinkSync(realProjectRoot, symlinkedCwd);

      // Default schema ('public') writes public--<email>.txt and creates .local/.gitignore
      const defaultPath = writeGeneratedPasswordFile(
        "Alice@Acme.test",
        "SecretPass123!",
        undefined,
        symlinkedCwd,
      );
      expect(defaultPath).toBe(
        path.join(symlinkedCwd, ".local/credentials/public--alice@acme.test.txt"),
      );
      expect(readFileSync(defaultPath, "utf8")).toBe("SecretPass123!\n");
      expect(statSync(defaultPath).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(defaultPath)).mode & 0o777).toBe(0o700);
      expect(readFileSync(path.join(symlinkedCwd, ".local/.gitignore"), "utf8")).toBe("*\n");

      // Multi-app provisioning from the same directory keeps distinct credential files per authSchema
      const crmPath = writeGeneratedPasswordFile(
        "alice@acme.test",
        "CrmSecret111!",
        "auth_crm",
        symlinkedCwd,
      );
      const companyDataPath = writeGeneratedPasswordFile(
        "alice@acme.test",
        "CompanyDataSecret222!",
        "auth_company_data",
        symlinkedCwd,
      );
      expect(crmPath).toBe(
        path.join(symlinkedCwd, ".local/credentials/auth_crm--alice@acme.test.txt"),
      );
      expect(companyDataPath).toBe(
        path.join(symlinkedCwd, ".local/credentials/auth_company_data--alice@acme.test.txt"),
      );
      expect(readFileSync(crmPath, "utf8")).toBe("CrmSecret111!\n");
      expect(readFileSync(companyDataPath, "utf8")).toBe("CompanyDataSecret222!\n");
      expect(readFileSync(defaultPath, "utf8")).toBe("SecretPass123!\n");

      // Symlinked target file inside .local/credentials is refused without touching victim
      const victimFile = path.join(outer, "victim.txt");
      writeFileSync(victimFile, "preserve-me");
      const linkTarget = path.join(symlinkedCwd, ".local/credentials/auth_crm--eve@acme.test.txt");
      symlinkSync(victimFile, linkTarget);
      expect(() =>
        writeGeneratedPasswordFile("eve@acme.test", "ShouldNotWrite", "auth_crm", symlinkedCwd),
      ).toThrow(/symbolic link/);
      expect(readFileSync(victimFile, "utf8")).toBe("preserve-me");

      // Symlinked .local directory beneath cwd is also refused
      const symlinkLocalProject = path.join(outer, "bad-local-project");
      mkdirSync(symlinkLocalProject, { recursive: true });
      const outsideDir = path.join(outer, "outside-local");
      mkdirSync(outsideDir, { recursive: true });
      symlinkSync(outsideDir, path.join(symlinkLocalProject, ".local"));
      expect(() =>
        writeGeneratedPasswordFile(
          "mallory@acme.test",
          "ShouldNotEscape",
          "auth_crm",
          symlinkLocalProject,
        ),
      ).toThrow(/symbolic link/);

      // Inside a git repo (including through a symlinked project root), an existing .local/.gitignore
      // that does NOT ignore credentials/ is refused via git check-ignore
      const customGitignoreProject = path.join(outer, "custom-gitignore-project");
      mkdirSync(path.join(customGitignoreProject, ".local"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: customGitignoreProject });
      writeFileSync(
        path.join(customGitignoreProject, ".local/.gitignore"),
        "# custom rules\nrestore-points/\n",
      );
      expect(() =>
        writeGeneratedPasswordFile(
          "alice@acme.test",
          "UncoveredPass1!",
          "auth_crm",
          customGitignoreProject,
        ),
      ).toThrow(/not ignored by git/);
      const linkedCustomGitignoreProject = path.join(outer, "linked-custom-gitignore-project");
      symlinkSync(customGitignoreProject, linkedCustomGitignoreProject);
      expect(() =>
        writeGeneratedPasswordFile(
          "alice@acme.test",
          "UncoveredLinkedPass1!",
          "auth_crm",
          linkedCustomGitignoreProject,
        ),
      ).toThrow(/not ignored by git/);

      // When .local/.gitignore is missing inside a git repo, '*' is created and credential write succeeds
      const freshGitProject = path.join(outer, "fresh-git-project");
      mkdirSync(freshGitProject, { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: freshGitProject });
      const freshPath = writeGeneratedPasswordFile(
        "alice@acme.test",
        "FreshGitPass1!",
        "auth_crm",
        freshGitProject,
      );
      expect(readFileSync(path.join(freshGitProject, ".local/.gitignore"), "utf8")).toBe("*\n");
      expect(readFileSync(freshPath, "utf8")).toBe("FreshGitPass1!\n");

      // Symlinked .local/.gitignore is refused without modifying victim
      const symlinkGitignoreProject = path.join(outer, "bad-gitignore-project");
      mkdirSync(path.join(symlinkGitignoreProject, ".local"), { recursive: true });
      symlinkSync(victimFile, path.join(symlinkGitignoreProject, ".local/.gitignore"));
      expect(() =>
        writeGeneratedPasswordFile(
          "mallory@acme.test",
          "ShouldNotTouchGitignoreTarget",
          "auth_crm",
          symlinkGitignoreProject,
        ),
      ).toThrow(/symbolic link/);
      expect(readFileSync(victimFile, "utf8")).toBe("preserve-me");

      // Distinct valid emails (+ vs _) map to distinct files without overwriting one another
      const plusPath = writeGeneratedPasswordFile(
        "a+b@acme.test",
        "PlusPass123!",
        "auth_crm",
        symlinkedCwd,
      );
      const underscorePath = writeGeneratedPasswordFile(
        "a_b@acme.test",
        "UnderscorePass456!",
        "auth_crm",
        symlinkedCwd,
      );
      expect(encodeEmailForCredentialFilename("a+b@acme.test")).toBe("a%2bb@acme.test");
      expect(plusPath).not.toBe(underscorePath);
      expect(readFileSync(plusPath, "utf8")).toBe("PlusPass123!\n");
      expect(readFileSync(underscorePath, "utf8")).toBe("UnderscorePass456!\n");

      // Different databases keep distinct credential files even for the same authSchema + email.
      const dbOnePath = writeGeneratedPasswordFile(
        "alice@acme.test",
        "DbOnePass111!",
        "public",
        symlinkedCwd,
        "password",
        "postgresql://app:do-not-leak@127.0.0.1:5432/tasks",
      );
      const dbTwoPath = writeGeneratedPasswordFile(
        "alice@acme.test",
        "DbTwoPass222!",
        "public",
        symlinkedCwd,
        "password",
        "postgresql://app:do-not-leak@127.0.0.1:5432/tasks_check",
      );
      expect(dbOnePath).not.toBe(dbTwoPath);
      expect(path.basename(dbOnePath)).toMatch(
        /^public--tasks-[0-9a-f]{8}--alice@acme\.test\.txt$/,
      );
      expect(path.basename(dbTwoPath)).toMatch(
        /^public--tasks_check-[0-9a-f]{8}--alice@acme\.test\.txt$/,
      );
      expect(dbOnePath).not.toContain("do-not-leak");
      expect(dbTwoPath).not.toContain("do-not-leak");
      expect(readFileSync(dbOnePath, "utf8")).toBe("DbOnePass111!\n");
      expect(readFileSync(dbTwoPath, "utf8")).toBe("DbTwoPass222!\n");

      // Failed onGeneratedPassword rolls back addPerson before COMMIT so a retry succeeds cleanly
      const { pool: rollbackPool, queries: rollbackQueries } = createFakePool();
      await expect(
        addPerson({
          database: rollbackPool,
          authSchema: "auth_crm",
          organizationId: "acme",
          email: "retry@acme.test",
          onGeneratedPassword: () => {
            throw new Error("disk write failed");
          },
        }),
      ).rejects.toThrow(/disk write failed/);
      expect(rollbackQueries.some((q) => q.sql === "COMMIT")).toBe(false);
      expect(rollbackQueries.some((q) => q.sql === "ROLLBACK")).toBe(true);

      await expect(
        runAuthCli(["people", "add", "alice@acme.test", "--password", "Password1234!"]),
      ).rejects.toThrow(/Unknown option: --password/);
      await expect(
        runAuthCli(["people", "add", "alice@acme.test", "--password-file", "out.txt"]),
      ).rejects.toThrow(/Unknown option: --password-file/);
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  test("createAppAuth exposes passwordResetEnabled and validates resetPasswordTokenExpiresIn", () => {
    const { pool } = createFakePool();
    const disabled = createAppAuth({
      database: pool,
      authSchema: "auth_crm",
      origin: "https://app.example.com",
      secret: "0123456789abcdef0123456789abcdef", // gitleaks:allow
      appId: "crm",
      organizationId: "acme",
      name: "CRM",
    });
    expect(disabled.passwordResetEnabled).toBe(false);

    const enabled = createAppAuth({
      database: pool,
      authSchema: "auth_crm",
      origin: "https://app.example.com",
      secret: "0123456789abcdef0123456789abcdef", // gitleaks:allow
      appId: "crm",
      organizationId: "acme",
      name: "CRM",
      sendResetPassword: async () => {},
      resetPasswordTokenExpiresIn: 1800,
    });
    expect(enabled.passwordResetEnabled).toBe(true);

    expect(() =>
      createAppAuth({
        database: pool,
        origin: "https://app.example.com",
        secret: "0123456789abcdef0123456789abcdef", // gitleaks:allow
        appId: "crm",
        organizationId: "acme",
        name: "CRM",
        resetPasswordTokenExpiresIn: 30,
      }),
    ).toThrow(/resetPasswordTokenExpiresIn/);
  });

  test("createPasswordResetLink issues Better Auth verification token for active members and validates inputs", async () => {
    const { pool, queries } = createFakePool({ existingMemberId: "member-1" });
    let capturedUrl = "";
    const issued = await createPasswordResetLink({
      database: pool,
      authSchema: "auth_crm",
      organizationId: "acme",
      email: "Alice@Example.com",
      origin: "https://app.example.com",
      expiresInSeconds: 1800,
      onResetLink: (url) => {
        capturedUrl = url;
      },
    });

    expect(issued.email).toBe("alice@example.com");
    expect(issued.userId).toBe("user-123");
    expect(issued.url).toBe(capturedUrl);
    const parsed = new URL(issued.url);
    expect(parsed.origin).toBe("https://app.example.com");
    expect(parsed.pathname).toBe("/auth/reset-password");
    const token = parsed.searchParams.get("token");
    expect(token).toBeTruthy();

    const insertVerification = queries.find((q) => q.sql.includes('insert into "verification"'));
    expect(insertVerification?.values?.[1]).toBe(`reset-password:${token}`);
    expect(insertVerification?.values?.[2]).toBe("user-123");
    expect(queries.some((q) => q.sql === "COMMIT")).toBe(true);

    // Non-member refusal
    const { pool: nonMemberPool } = createFakePool();
    await expect(
      createPasswordResetLink({
        database: nonMemberPool,
        organizationId: "acme",
        email: "alice@example.com",
        origin: "https://app.example.com",
      }),
    ).rejects.toThrow(/No active member found/);

    // Invalid origin (including non-local plain http:) / resetPath / expiresInSeconds
    await expect(
      createPasswordResetLink({
        database: pool,
        organizationId: "acme",
        email: "alice@example.com",
        origin: "https://app.example.com/extra",
      }),
    ).rejects.toThrow(/Auth origin/);
    await expect(
      createPasswordResetLink({
        database: pool,
        organizationId: "acme",
        email: "alice@example.com",
        origin: "http://app.example.com",
      }),
    ).rejects.toThrow(/https:\/\//);
    await expect(
      createPasswordResetLink({
        database: pool,
        organizationId: "acme",
        email: "alice@example.com",
        origin: "https://app.example.com",
        resetPath: "//evil.example",
      }),
    ).rejects.toThrow(/resetPath/);
    await expect(
      createPasswordResetLink({
        database: pool,
        organizationId: "acme",
        email: "alice@example.com",
        origin: "https://app.example.com",
        expiresInSeconds: 10,
      }),
    ).rejects.toThrow(/expiresInSeconds/);

    // Rollback on onResetLink failure
    const { pool: rollbackPool, queries: rollbackQueries } = createFakePool({
      existingMemberId: "member-1",
    });
    await expect(
      createPasswordResetLink({
        database: rollbackPool,
        organizationId: "acme",
        email: "alice@example.com",
        origin: "https://app.example.com",
        onResetLink: () => {
          throw new Error("disk write failed");
        },
      }),
    ).rejects.toThrow(/disk write failed/);
    expect(rollbackQueries.some((q) => q.sql === "COMMIT")).toBe(false);
    expect(rollbackQueries.some((q) => q.sql === "ROLLBACK")).toBe(true);

    // CLI option validation for reset-link
    await expect(
      runAuthCli(["people", "add", "alice@example.com", "--origin", "https://app.example.com"]),
    ).rejects.toThrow(/--origin, --reset-path, and --expires/);
    await expect(
      runAuthCli(["people", "add", "alice@example.com", "--expires", "3600"]),
    ).rejects.toThrow(/--origin, --reset-path, and --expires/);
    await expect(
      runAuthCli(["people", "reset-link", "alice@example.com", "--expires", "abc"]),
    ).rejects.toThrow(/--expires must be an integer/);
    expect(queries.some((q) => q.sql.includes('delete from "verification"'))).toBe(true);
    expect(() =>
      writeGeneratedPasswordFile(
        "alice@example.com",
        "secret",
        "public",
        process.cwd(),
        "invalid" as unknown as "password",
      ),
    ).toThrow(/Credential file kind/);
  });

  const databaseUrl = process.env.KERNEL_TEST_DATABASE_URL?.trim();
  const databaseTest = databaseUrl ? test : test.skip;
  databaseTest("password reset revokes sessions and rejects replay", async () => {
    const authSchema = `auth_reset_${randomUUID().replace(/-/gu, "").slice(0, 12)}`;
    const pool = new Pool({ connectionString: databaseUrl, max: 2 });
    const schemaSql = readFileSync(new URL("../../../auth/schema.sql", import.meta.url), "utf8");

    try {
      await pool.query(`create schema "${authSchema}"`);
      const setupClient = await pool.connect();
      try {
        await setupClient.query(`set search_path to "${authSchema}", pg_catalog`);
        await setupClient.query(schemaSql);
      } finally {
        setupClient.release();
      }

      const origin = "http://localhost:3000";
      const appAuth = createAppAuth({
        database: pool,
        authSchema,
        origin,
        secret: "0123456789abcdef0123456789abcdef", // gitleaks:allow
        appId: "reset-test",
        organizationId: "acme",
        name: "Reset Test",
      });

      const added = await addPerson({
        database: pool,
        authSchema,
        organizationId: "acme",
        email: "pilot@example.com",
        name: "Pilot User",
      });

      // Sign in with initial temporary password to create an active session.
      const signInBefore = await appAuth.auth.handler(
        new Request(`${origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            email: "pilot@example.com",
            password: added.generatedPassword,
          }),
        }),
      );
      expect(signInBefore.status).toBe(200);
      const sessionsBefore = await pool.query<{ count: string }>(
        `select count(*)::text as count from "${authSchema}"."session" where "userId" = $1`,
        [added.userId],
      );
      expect(Number(sessionsBefore.rows[0]?.count)).toBeGreaterThan(0);

      // Issue one-time reset link and consume it through Better Auth's /api/auth/reset-password endpoint.
      const issued = await createPasswordResetLink({
        database: pool,
        authSchema,
        organizationId: "acme",
        email: "pilot@example.com",
        origin,
      });
      const token = new URL(issued.url).searchParams.get("token");
      expect(token).toBeTruthy();

      const resetRes = await appAuth.auth.handler(
        new Request(`${origin}/api/auth/reset-password`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ token, newPassword: "NewPilotPassword!234" }),
        }),
      );
      expect(resetRes.status).toBe(200);

      // Existing sessions must be revoked atomically on password reset.
      const sessionsAfter = await pool.query<{ count: string }>(
        `select count(*)::text as count from "${authSchema}"."session" where "userId" = $1`,
        [added.userId],
      );
      expect(Number(sessionsAfter.rows[0]?.count)).toBe(0);

      // Token is single-use: replaying it fails.
      const replayRes = await appAuth.auth.handler(
        new Request(`${origin}/api/auth/reset-password`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ token, newPassword: "AnotherPassword!234" }),
        }),
      );
      expect(replayRes.status).toBe(400);

      // Sign in succeeds with the new password.
      const signInAfter = await appAuth.auth.handler(
        new Request(`${origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            email: "pilot@example.com",
            password: "NewPilotPassword!234",
          }),
        }),
      );
      expect(signInAfter.status).toBe(200);
    } finally {
      await pool.query(`drop schema if exists "${authSchema}" cascade`).catch(() => {});
      await pool.end();
    }
  });

  test("encodeDatabaseForCredentialFilename isolates omitted database names by effective user", () => {
    const prevPgDatabase = process.env.PGDATABASE;
    const prevPgUser = process.env.PGUSER;
    delete process.env.PGDATABASE;
    delete process.env.PGUSER;
    const tempDir = mkdtempSync(path.join(tmpdir(), "arrusted-cred-omitted-db-"));
    try {
      const aliceTag = encodeDatabaseForCredentialFilename(
        "postgresql://alice:secret@127.0.0.1:5432",
      );
      const bobTag = encodeDatabaseForCredentialFilename("postgresql://bob:secret@127.0.0.1:5432");
      expect(aliceTag).toMatch(/^alice-[a-f0-9]{8}$/);
      expect(bobTag).toMatch(/^bob-[a-f0-9]{8}$/);
      expect(aliceTag).not.toBe(bobTag);

      expect(encodeDatabaseForCredentialFilename("postgresql://alice:secret@127.0.0.1:5432/")).toBe(
        aliceTag,
      );
      expect(encodeDatabaseForCredentialFilename("postgresql://bob:secret@127.0.0.1:5432/")).toBe(
        bobTag,
      );

      const aliceFile = writeGeneratedPasswordFile(
        "owner@example.com",
        "alice-temp-password",
        "public",
        tempDir,
        "password",
        "postgresql://alice:secret@127.0.0.1:5432",
      );
      const bobFile = writeGeneratedPasswordFile(
        "owner@example.com",
        "bob-temp-password",
        "public",
        tempDir,
        "password",
        "postgresql://bob:secret@127.0.0.1:5432",
      );
      expect(aliceFile).not.toBe(bobFile);
      expect(readFileSync(aliceFile, "utf8")).toBe("alice-temp-password\n");
      expect(readFileSync(bobFile, "utf8")).toBe("bob-temp-password\n");

      // Preserve case for Unix domain socket paths while still lowercasing DNS hostnames.
      const socketATag = encodeDatabaseForCredentialFilename(
        "postgresql:///app?host=/tmp/ClusterA",
      );
      const socketLowerTag = encodeDatabaseForCredentialFilename(
        "postgresql:///app?host=/tmp/clustera",
      );
      expect(socketATag).not.toBe(socketLowerTag);
      const socketAFile = writeGeneratedPasswordFile(
        "owner@example.com",
        "cluster-a-password",
        "public",
        tempDir,
        "password",
        "postgresql:///app?host=/tmp/ClusterA",
      );
      const socketLowerFile = writeGeneratedPasswordFile(
        "owner@example.com",
        "cluster-lower-password",
        "public",
        tempDir,
        "password",
        "postgresql:///app?host=/tmp/clustera",
      );
      expect(socketAFile).not.toBe(socketLowerFile);
      expect(readFileSync(socketAFile, "utf8")).toBe("cluster-a-password\n");
      expect(readFileSync(socketLowerFile, "utf8")).toBe("cluster-lower-password\n");
      expect(
        encodeDatabaseForCredentialFilename("postgresql://alice:secret@DB.Example.COM:5432/app"),
      ).toBe(
        encodeDatabaseForCredentialFilename("postgresql://alice:secret@db.example.com:5432/app"),
      );

      // Combined credential filename stays within the 255-byte component limit even for long
      // schema, database, and email combinations, while keeping distinct addresses separate.
      const longSchema = `auth_${"s".repeat(40)}`;
      const longDbUrl = `postgresql://alice:secret@127.0.0.1:5432/${"d".repeat(40)}`;
      const longEmailA = `${"a".repeat(160)}@example.com`;
      const longEmailB = `${"a".repeat(159)}b@example.com`;
      const longPasswordA = writeGeneratedPasswordFile(
        longEmailA,
        "secret-a",
        longSchema,
        tempDir,
        "password",
        longDbUrl,
      );
      const longPasswordB = writeGeneratedPasswordFile(
        longEmailB,
        "secret-b",
        longSchema,
        tempDir,
        "password",
        longDbUrl,
      );
      const longResetA = writeGeneratedPasswordFile(
        longEmailA,
        "https://app.example.com/reset?token=1",
        longSchema,
        tempDir,
        "reset-link",
        longDbUrl,
      );
      expect(Buffer.byteLength(path.basename(longPasswordA), "utf8")).toBeLessThanOrEqual(255);
      expect(Buffer.byteLength(path.basename(longResetA), "utf8")).toBeLessThanOrEqual(255);
      expect(longPasswordA).not.toBe(longPasswordB);
    } finally {
      if (prevPgDatabase === undefined) delete process.env.PGDATABASE;
      else process.env.PGDATABASE = prevPgDatabase;
      if (prevPgUser === undefined) delete process.env.PGUSER;
      else process.env.PGUSER = prevPgUser;
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
