"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "arrusted/ui";

export function CopyUrlButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Button intent="secondary" size="sm" onClick={() => void onCopy()}>
      {copied ? "Copied" : "Copy URL"}
    </Button>
  );
}
