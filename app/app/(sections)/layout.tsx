import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getIdentity } from "../data/auth";
import { definition, tableLabel } from "../data/canvas";
import { SignOut } from "../auth/sign-out";
async function SignedIn({ children }: { children: ReactNode }) {
  try {
    const requestHeaders = await headers();
    await getIdentity().session(requestHeaders);
  } catch (error) {
    if (error && typeof error === "object" && "status" in error && error.status === 401)
      redirect("/auth/sign-in");
    throw error;
  }
  return children;
}
export default function SectionsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="site-header">
        <Link href="/">
          <strong>Starter</strong>
        </Link>
        <nav aria-label="Main">
          <Link href="/">Tables</Link>
          {definition.models.map((model) => (
            <Link key={model.id} href={`/tables/${model.id}`}>
              {tableLabel(model)}
            </Link>
          ))}
          <Link href="/overview">Overview</Link>
          <Link href="/settings/mcp">Connect AI</Link>
        </nav>
        <SignOut />
      </header>
      <Suspense fallback={<main className="page">Loading your workspace…</main>}>
        <SignedIn>{children}</SignedIn>
      </Suspense>
    </>
  );
}
