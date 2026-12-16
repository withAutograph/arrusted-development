import { useState } from "react";

import { cx } from "./utils";

export type AvatarSize = "xs" | "sm" | "md" | "lg";
export type AvatarTone = "neutral" | "info" | "success" | "warning" | "danger";

export type AvatarProps = {
  /** The display name. Drives the initials, the tone and the accessible name. */
  name: string;
  /** An optional image. The initials show when the image is absent or fails. */
  src?: string;
  size?: AvatarSize;
  /** Overrides the tone that the name selects. */
  tone?: AvatarTone;
  /** Set when a visible label repeats the name next to the avatar. */
  decorative?: boolean;
  className?: string;
};

const sizeClass: Record<AvatarSize, string> = {
  xs: "size-[var(--size-avatar-xs)] text-[length:var(--text-micro)]",
  sm: "size-[var(--size-avatar-sm)] text-[length:var(--text-caption)]",
  md: "size-[var(--size-avatar-md)] text-[length:var(--text-body)]",
  lg: "size-[var(--size-avatar-lg)] text-[length:var(--text-title)]",
};

const toneClass: Record<AvatarTone, string> = {
  neutral: "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]",
  info: "bg-[var(--color-status-info-bg)] text-[var(--color-status-info-ink)]",
  success: "bg-[var(--color-status-success-bg)] text-[var(--color-status-success-ink)]",
  warning: "bg-[var(--color-status-warning-bg)] text-[var(--color-status-warning-ink)]",
  danger: "bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-ink)]",
};

// Danger stays out of the rotation: a red avatar reads as an error state.
const rotation: AvatarTone[] = ["info", "success", "warning", "neutral"];

/** Returns up to two initials: the first letters of the first and last words. */
export function avatarInitials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "?";
  const firstWord = words[0] ?? "";
  const lastWord = words.length > 1 ? (words[words.length - 1] ?? "") : "";
  const first = Array.from(firstWord)[0] ?? "";
  const last = Array.from(lastWord)[0] ?? "";
  return `${first}${last}`.toUpperCase();
}

/** Returns the same tone for the same name on every render and every page. */
export function avatarTone(name: string): AvatarTone {
  let hash = 0;
  for (const char of name.trim().toLowerCase()) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  return rotation[hash % rotation.length] ?? "neutral";
}

export function Avatar(props: AvatarProps) {
  const { name, src, size = "sm", tone, decorative = false, className } = props;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;
  const a11y = decorative ? { "aria-hidden": true as const } : { role: "img", "aria-label": name };

  return (
    <span
      {...a11y}
      data-avatar
      title={decorative ? undefined : name}
      className={cx(
        "inline-grid shrink-0 select-none place-items-center overflow-hidden rounded-[var(--radius-pill)] font-[var(--font-weight-semibold)] leading-none tracking-[var(--tracking-ui-tight)]",
        sizeClass[size],
        toneClass[tone ?? avatarTone(name)],
        className,
      )}
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          onError={() => setFailedSrc(src ?? null)}
        />
      ) : (
        avatarInitials(name)
      )}
    </span>
  );
}

export type AvatarGroupProps = {
  people: Array<{ id: string; name: string; src?: string }>;
  /** Avatars beyond this count collapse into a `+N` chip. */
  max?: number;
  size?: AvatarSize;
  /** The accessible name of the group, such as "Reviewers". */
  label?: string;
  className?: string;
};

/** An overlapping stack of avatars. The overflow chip names the hidden people. */
export function AvatarGroup(props: AvatarGroupProps) {
  const { people, max = 4, size = "sm", label, className } = props;
  const visible = people.slice(0, Math.max(1, max));
  const hidden = people.slice(visible.length);

  return (
    <span
      role="group"
      aria-label={label}
      data-avatar-group
      className={cx("inline-flex items-center", className)}
    >
      {visible.map((person, index) => (
        <Avatar
          key={person.id}
          name={person.name}
          src={person.src}
          size={size}
          className={cx(
            "ring-2 ring-[var(--color-bg-surface)]",
            index > 0 && "-ml-[var(--space-1)]",
          )}
        />
      ))}
      {hidden.length > 0 ? (
        <span
          role="img"
          aria-label={`${hidden.length} more: ${hidden.map((person) => person.name).join(", ")}`}
          title={hidden.map((person) => person.name).join(", ")}
          className={cx(
            "-ml-[var(--space-1)] inline-grid shrink-0 place-items-center rounded-[var(--radius-pill)] bg-[var(--color-bg-muted)] font-[var(--font-weight-semibold)] leading-none text-[var(--color-text-secondary)] tabular-nums ring-2 ring-[var(--color-bg-surface)]",
            sizeClass[size],
          )}
        >
          +{hidden.length}
        </span>
      ) : null}
    </span>
  );
}
