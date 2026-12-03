import { useState } from "react";

import { RecordDetailComposition, type RecordDetailSpec } from "../compositions/RecordDetailPanel";
import { ReviewWorkspace, type ReviewQueueItemSpec } from "../compositions/workspaces";

export const workspaceNavigation = [
  { id: "overview", label: "Overview", href: "#overview", current: true },
  { id: "records", label: "Records", href: "#records" },
  { id: "reviews", label: "Reviews", href: "#reviews" },
];

const reviewQueue: ReviewQueueItemSpec[] = [
  {
    id: "north",
    label: "North region",
    description: "Two assumptions changed",
    status: { label: "Needs review", tone: "warning" },
  },
  {
    id: "central",
    label: "Central region",
    description: "One new note",
    status: { label: "Ready", tone: "success" },
  },
  {
    id: "west",
    label: "West region",
    description: "Owner requested changes",
    status: { label: "Returned", tone: "danger" },
  },
];

const details: Record<string, RecordDetailSpec> = {
  north: detail("North region", "Casey", "Two assumptions changed."),
  central: detail("Central region", "Morgan", "The plan is ready for approval."),
  west: detail("West region", "Avery", "The owner requested changes."),
};

export function ControlledReviewWorkspaceFixture() {
  const [selectedItemId, setSelectedItemId] = useState("north");
  const selectedDetail = details[selectedItemId] ?? details.north!;
  return (
    <ReviewWorkspace
      title="Plan review"
      description="Select an item to inspect its current proposal."
      navigation={workspaceNavigation.map((item) => ({ ...item, current: item.id === "reviews" }))}
      queue={reviewQueue}
      selectedItemId={selectedItemId}
      onSelectedItemChange={setSelectedItemId}
      detail={selectedDetail}
      detailSlot={
        <RecordDetailComposition spec={{ type: "record_detail", config: selectedDetail }} />
      }
    />
  );
}

function detail(title: string, owner: string, note: string): RecordDetailSpec {
  return {
    title,
    subtitle: "Regional plan",
    status: { label: "Open", tone: "info" },
    sections: [
      {
        id: "summary",
        title: "Summary",
        items: [
          { type: "field", id: "owner", label: "Owner", value: owner },
          { type: "note", id: "review-note", title: "Review note", body: note, tone: "neutral" },
        ],
      },
    ],
  };
}
