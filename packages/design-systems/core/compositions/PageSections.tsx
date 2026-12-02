import { cx } from "../components/utils";
import type { CompositionRegistry, CompositionSpec, CompositionTrust } from "./spec";
import { optionalString, requireArray, requireEnum, requireObject, requireString } from "./spec";

export type PageSectionSpan = "full" | "half" | "third";

/**
 * Block types a page may place. Workspaces own the page chrome, so they never
 * nest inside a page. Filters and forms need host callbacks, so they stay out.
 */
export const PAGE_SECTION_BLOCK_TYPES = [
  "banner",
  "kpi_strip",
  "chart",
  "data_table",
  "read_only_table",
  "record_detail",
  "activity_feed",
  "description_list",
  "empty_state",
] as const;

export type PageSectionBlockType = (typeof PAGE_SECTION_BLOCK_TYPES)[number];

/** One placed block. The input shape and the validated shape are the same. */
export type PageSection = {
  id: string;
  span: PageSectionSpan;
  type: PageSectionBlockType;
  title?: string;
  description?: string;
  config: unknown;
};

export type PageSectionsSpec = { sections: PageSection[] };

/**
 * Checks the page shape and every block against its own validator, so a bad
 * block fails before anything renders.
 */
export function createPageSectionsValidator(registry: Pick<CompositionRegistry, "validate">) {
  return function validatePageSectionsSpec(value: unknown): PageSectionsSpec {
    const object = requireObject(value, "page_sections.config");
    const ids = new Set<string>();
    const sections = requireArray(object.sections, "page_sections.sections", (item, index) => {
      const name = `page_sections.sections[${index}]`;
      const section = requireObject(item, name);
      const id = requireString(section.id, `${name}.id`);
      if (ids.has(id)) throw new Error(`page_sections.sections contains duplicate id: ${id}`);
      ids.add(id);
      const type = requireEnum(section.type, PAGE_SECTION_BLOCK_TYPES, `${name}.type`);
      const block = registry.validate({
        type,
        title: optionalString(section.title, `${name}.title`),
        description: optionalString(section.description, `${name}.description`),
        config: section.config,
      });
      return {
        id,
        span: requireEnum(
          section.span ?? "full",
          ["full", "half", "third"] as const,
          `${name}.span`,
        ),
        type,
        ...(block.title ? { title: block.title } : {}),
        ...(block.description ? { description: block.description } : {}),
        config: block.config,
      };
    });
    if (sections.length === 0) throw new Error("page_sections.sections must not be empty");
    return { sections };
  };
}

const spanClass: Record<PageSectionSpan, string> = {
  full: "lg:col-span-6",
  half: "lg:col-span-3",
  third: "md:col-span-3 lg:col-span-2",
};

export function PageSectionsComposition(props: {
  spec: CompositionSpec<"page_sections", PageSectionsSpec>;
  registry: Pick<CompositionRegistry, "render">;
  trust?: CompositionTrust;
}) {
  const { spec, registry, trust } = props;
  return (
    <div data-page-sections className="grid min-w-0 gap-[var(--space-4)]">
      {spec.title || spec.description ? (
        <header className="grid gap-[var(--space-1)]">
          {spec.title ? (
            <h2 className="m-0 text-[length:var(--text-section-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]">
              {spec.title}
            </h2>
          ) : null}
          {spec.description ? (
            <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
              {spec.description}
            </p>
          ) : null}
        </header>
      ) : null}
      <div className="grid min-w-0 grid-cols-1 gap-[var(--space-4)] md:grid-cols-6">
        {spec.config.sections.map((section) => (
          <div
            key={section.id}
            data-section-id={section.id}
            data-span={section.span}
            className={cx("grid min-w-0 md:col-span-6", spanClass[section.span])}
          >
            {registry.render(
              {
                type: section.type,
                title: section.title,
                description: section.description,
                config: section.config,
              },
              trust,
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
