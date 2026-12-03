import { buttonClassName } from "../components/Button";
import { DescriptionList } from "../components/DescriptionList";
import { EmptyState } from "../components/EmptyState";
import { InlineBanner } from "../components/InlineBanner";
import { Card } from "../components/Display";
import type {
  BannerSpec,
  ContentBlockLink,
  DescriptionListSpec,
  EmptyStateSpec,
} from "./ContentBlocks.validation";
import type { CompositionSpec } from "./spec";

function BlockLink(props: { link: ContentBlockLink; intent?: "secondary" | "primary" }) {
  return (
    <a
      href={props.link.href}
      className={buttonClassName({ intent: props.intent ?? "secondary", size: "sm" })}
    >
      {props.link.label}
    </a>
  );
}

export function BannerComposition(props: { spec: CompositionSpec<"banner", BannerSpec> }) {
  const { config } = props.spec;
  return (
    <InlineBanner
      tone={config.tone}
      title={config.title}
      description={config.description}
      actions={config.link ? <BlockLink link={config.link} /> : undefined}
    />
  );
}

export function DescriptionListComposition(props: {
  spec: CompositionSpec<"description_list", DescriptionListSpec>;
}) {
  const { spec } = props;
  const list = (
    <DescriptionList
      items={spec.config.items}
      layout={spec.config.layout}
      columns={spec.config.columns}
    />
  );
  if (!spec.title) return list;
  return (
    <Card title={spec.title} description={spec.description}>
      {list}
    </Card>
  );
}

export function EmptyStateComposition(props: {
  spec: CompositionSpec<"empty_state", EmptyStateSpec>;
}) {
  const { config } = props.spec;
  return (
    <EmptyState
      tone={config.tone}
      role={config.tone === "danger" ? "alert" : undefined}
      title={config.title}
      description={config.description}
      actions={config.link ? <BlockLink link={config.link} intent="primary" /> : undefined}
    />
  );
}
