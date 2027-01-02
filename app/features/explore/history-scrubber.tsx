"use client";

import { useRouter } from "next/navigation";
import { startTransition, useId, useOptimistic, useState } from "react";

/** One stop per effective day. Changes on the same day share a record view. */
export function HistoryScrubber({ dates, asOf }: { dates: string[]; asOf: string }) {
  const router = useRouter();
  const ticks = useId();
  const [pending, setPending] = useOptimistic(asOf);
  const [drag, setDrag] = useState<string>();
  if (dates.length < 2) return null;
  const stops = dates.includes(asOf) ? dates : [...dates, asOf].sort();
  const date = drag ?? pending;

  function navigate(day: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("date", day);
    startTransition(() => {
      setPending(day);
      router.replace(url.pathname + url.search, { scroll: false });
    });
  }

  return (
    <div className="mt-4 mb-6">
      <div className="flex justify-between text-sm tabular-nums">
        <span>{stops[0]}</span>
        <strong>{date}</strong>
        <span>{stops.at(-1)}</span>
      </div>
      <input
        aria-label="Record history date"
        aria-valuetext={date}
        className="w-full"
        type="range"
        min={0}
        max={stops.length - 1}
        list={ticks}
        value={stops.indexOf(date)}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag(date);
        }}
        onChange={(event) => {
          const day = stops[event.currentTarget.valueAsNumber]!;
          if (drag !== undefined) setDrag(day);
          else navigate(day);
        }}
        onPointerUp={(event) => {
          setDrag(undefined);
          navigate(stops[event.currentTarget.valueAsNumber]!);
        }}
        onLostPointerCapture={() => setDrag(undefined)}
      />
      <datalist id={ticks}>
        {stops.map((day, index) => (
          <option key={day} value={index} />
        ))}
      </datalist>
    </div>
  );
}
