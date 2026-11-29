# Security Policy

## Supported Versions

During the `0.1.x` alpha/pre-release series, security fixes are applied to the latest published `0.1.x` release of `@arrusted/*` (`@arrusted/core`, `@arrusted/auth`, `@arrusted/ui`, `@arrusted/cli-darwin-arm64`, `@arrusted/cli-linux-x64`) and `main`.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or pull requests.**

Use **GitHub Private Vulnerability Reporting** on this repository:
- Open the **Security** tab at `https://github.com/withAutograph/arrusted-development/security/advisories/new` and submit a private advisory.

Please include:
- A clear description of the vulnerability and its impact (for example, CUE authorization bypass, SQL/RLS isolation escape, auth/session boundary bypass, or CLI credential/path-traversal issue).
- Minimal reproduction steps or a failing test fixture.
- Affected package version(s) and environment details (Postgres version, OS/arch, Node/Bun version).

## Response Process

- We aim to acknowledge private reports within **3 business days**.
- Once confirmed, we will coordinate a fix and release a patched `@arrusted/*` version before public disclosure.
