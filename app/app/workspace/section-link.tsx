"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function SectionLink({
  href,
  childPaths = [href],
  children,
}: {
  href: string;
  childPaths?: string[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const withinSection = childPaths.some(
    (path) => pathname === path || pathname?.startsWith(`${path}/`),
  );
  const current = pathname === href ? "page" : withinSection ? "location" : undefined;
  return (
    <Link href={href} aria-current={current}>
      {children}
    </Link>
  );
}
