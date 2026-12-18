import { createElement, type HTMLAttributes } from "react";

import { cx } from "./utils";

export type SurfaceAppearance = "outlined" | "raised";
export type SurfaceElement = "div" | "article" | "section" | "nav" | "aside";

export type SurfaceProps = HTMLAttributes<HTMLElement> & {
  as?: SurfaceElement;
  appearance?: SurfaceAppearance;
};

const appearanceClass: Record<SurfaceAppearance, string> = {
  outlined:
    "rounded-[var(--radius-panel)] border-[length:var(--border-width-default)] border-solid border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]",
  raised:
    "rounded-[var(--radius-panel)] border-[length:var(--border-width-default)] border-solid border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] shadow-[var(--shadow-card-soft)]",
};

export function Surface(props: SurfaceProps) {
  const { as = "div", appearance = "outlined", className, ...rest } = props;
  return createElement(as, {
    ...rest,
    className: cx(appearanceClass[appearance], className),
  });
}
