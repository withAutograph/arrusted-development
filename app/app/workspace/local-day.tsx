"use client";

import { useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";

import { todayEffectiveDate } from "arrusted/calendar";

export function OpenToday({ invalid, timeZone }: { invalid: boolean; timeZone?: string }) {
  const router = useRouter();
  const openToday = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("date", todayEffectiveDate(timeZone));
    router.replace(url.pathname + url.search + url.hash, { scroll: false });
  }, [router, timeZone]);
  useEffect(() => {
    if (!invalid) openToday();
  }, [invalid, openToday]);
  if (invalid)
    return (
      <p role="alert">
        Invalid date. <button onClick={openToday}>View today</button>
      </p>
    );
  return <p role="status">Loading today’s records…</p>;
}
