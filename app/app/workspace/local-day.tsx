"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function localDay(now = new Date()) {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

// The server cannot infer a visitor's calendar day. Resolve an undated
// visit once in the browser, before loading records or enabling edits.
export function OpenToday() {
  const router = useRouter();
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("date", localDay());
    router.replace(url.pathname + url.search + url.hash, { scroll: false });
  }, [router]);
  return <p role="status">Loading today’s records…</p>;
}
