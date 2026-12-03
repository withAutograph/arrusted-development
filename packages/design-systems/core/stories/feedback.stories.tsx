import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Refresh, Search } from "../icons";
import {
  Button,
  Card,
  EmptyState,
  InlineBanner,
  ProgressBar,
  Skeleton,
  SkeletonText,
} from "../components";

const meta = {
  title: "Design System/Feedback",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)]">
        <div className="mx-auto grid max-w-[960px] gap-[var(--space-4)]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

export const Banners: Story = {
  render: () => <BannerFixture />,
};

function BannerFixture() {
  const [dismissed, setDismissed] = useState(false);
  return (
    <>
      <InlineBanner
        tone="info"
        title="Numbers include pending items"
        description="Pending items count toward totals until someone archives them."
      />
      <InlineBanner
        tone="success"
        title="12 items updated"
        description="The changes apply to Group A and Group B."
        actions={
          <Button size="sm" intent="secondary">
            View items
          </Button>
        }
      />
      <InlineBanner
        tone="warning"
        title="Data is 3 days old"
        description="The last sync with Acme finished on 2026-09-12."
        actions={
          <Button size="sm" intent="secondary" leading={<Refresh />}>
            Sync now
          </Button>
        }
      />
      <InlineBanner
        tone="danger"
        title="Import stopped at row 48"
        description="Row 48 has no value for Owner. Fix the file and import it again."
      />
      {dismissed ? (
        <Button size="sm" intent="ghost" onClick={() => setDismissed(false)}>
          Show the dismissible banner
        </Button>
      ) : (
        <InlineBanner
          tone="neutral"
          title="Beta Corp shares this workspace"
          onDismiss={() => setDismissed(true)}
        />
      )}
    </>
  );
}

export const EmptyStates: Story = {
  render: () => (
    <>
      <EmptyState
        title="No items yet"
        description="Items appear here after the first import from Acme."
        actions={<Button intent="primary">Import items</Button>}
      />
      <div className="grid gap-[var(--space-4)] md:grid-cols-2">
        <Card title="Search results">
          <EmptyState
            appearance="plain"
            icon={Search}
            headingLevel={3}
            title="No matches for “Item Zeta”"
            description="Check the spelling or clear the filters."
            actions={
              <Button size="sm" intent="secondary">
                Clear filters
              </Button>
            }
          />
        </Card>
        <EmptyState
          tone="danger"
          role="alert"
          headingLevel={3}
          title="Group A is unavailable"
          description="The data service did not respond."
          actions={
            <Button size="sm" intent="secondary" leading={<Refresh />}>
              Try again
            </Button>
          }
        />
      </div>
    </>
  ),
};

export const Loading: Story = {
  render: () => (
    <div className="grid gap-[var(--space-4)] md:grid-cols-2">
      <Card title="Summary">
        <div aria-busy="true" aria-label="Loading summary" className="grid gap-[var(--space-4)]">
          <div className="flex items-center gap-[var(--space-3)]">
            <Skeleton shape="circle" />
            <div className="grid flex-1 gap-[var(--space-2)]">
              <Skeleton width="40%" />
              <Skeleton width="24%" />
            </div>
          </div>
          <SkeletonText lines={4} />
        </div>
      </Card>
      <Card title="Metrics">
        <div
          aria-busy="true"
          aria-label="Loading metrics"
          className="grid grid-cols-2 gap-[var(--space-3)]"
        >
          <Skeleton shape="block" height="72px" />
          <Skeleton shape="block" height="72px" />
          <Skeleton shape="block" height="72px" />
          <Skeleton shape="block" height="72px" />
        </div>
      </Card>
    </div>
  ),
};

export const Progress: Story = {
  render: () => (
    <Card
      title="Progress and meters"
      description="Progress moves toward done. A meter shows a level."
    >
      <div className="grid gap-[var(--space-5)] md:grid-cols-2">
        <ProgressBar label="Importing items" value={64} hint="640 of 1,000 rows" />
        <ProgressBar label="Preparing export" hint="The file size is not known yet." />
        <ProgressBar
          kind="meter"
          label="Seats used"
          value={18}
          max={20}
          valueLabel="18 of 20"
          tone="warning"
        />
        <ProgressBar kind="meter" label="Storage used" value={32} tone="success" size="sm" />
        <ProgressBar kind="meter" label="Error budget spent" value={96} tone="danger" size="sm" />
        <ProgressBar
          kind="meter"
          label="Items reviewed"
          value={3}
          max={12}
          valueLabel="3 of 12"
          tone="neutral"
          size="sm"
        />
      </div>
    </Card>
  ),
};
