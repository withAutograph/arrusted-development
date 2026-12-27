import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { appId } from "../data/auth";
import { currentScope } from "../data/context";
import { SignOut } from "../auth/sign-out";
import { SectionLink } from "./section-link";
type SectionProps = { children: ReactNode; reviewId?: number };

async function SignedIn({ children, reviewId }: SectionProps) {
  try {
    await currentScope();
  } catch (error) {
    if (error && typeof error === "object" && "status" in error && error.status === 401)
      redirect(
        reviewId === undefined ? "/auth/sign-in" : `/auth/sign-in?redirectTo=/review/${reviewId}`,
      );
    throw error;
  }
  return children;
}
export function SectionShell({ children, reviewId }: SectionProps) {
  return (
    <>
      <header className="site-header">
        <Link href="/">
          <strong>Starter</strong>
        </Link>
        <nav aria-label="Main">
          <SectionLink href="/" childPaths={["/tables", `/${appId}`]}>
            Tables
          </SectionLink>
          <SectionLink href="/explore">Explore</SectionLink>
          <SectionLink href="/overview">Overview</SectionLink>
          <SectionLink href="/settings/mcp">Connect AI</SectionLink>
        </nav>
        <SignOut />
      </header>
      <Suspense fallback={<main className="page">Loading your workspace…</main>}>
        <SignedIn reviewId={reviewId}>{children}</SignedIn>
      </Suspense>
    </>
  );
}
