import { type LookupSeedRow, type ModelBlock } from "@domain-libs/_shared";

export const PERFORMANCE_RATING_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "exceeds",
    values: {
      name: "Exceeds Expectations",
      known_aliases: ["exceeds", "exceeds_expectations"],
    },
  },
  {
    seed_id: "meets",
    values: {
      name: "Meets Expectations",
      known_aliases: ["meets", "meets_expectations"],
    },
  },
  {
    seed_id: "needs_improvement",
    values: {
      name: "Needs Improvement",
      known_aliases: ["needs_improvement", "needs-improvement"],
    },
  },
  {
    seed_id: "unsatisfactory",
    values: {
      name: "Unsatisfactory",
      known_aliases: ["unsatisfactory"],
    },
  },
];

export const lookup_performance_blocks: ModelBlock[] = [];
