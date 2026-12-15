import { LOOKUP_MODEL_FIELDS } from "./lookup-helpers";
import type { ImportIdentityPolicy, LookupSeedRow, ModelBlock } from "./_types";

const PNL_CATEGORY_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "cogs",
    values: { name: "Cost of Goods Sold", known_aliases: [] },
  },
  {
    seed_id: "r_and_d",
    values: { name: "R&D", known_aliases: ["r-and-d"] },
  },
  {
    seed_id: "sales_marketing",
    values: {
      name: "Sales & Marketing",
      known_aliases: ["sales-marketing"],
    },
  },
  {
    seed_id: "g_and_a",
    values: {
      name: "General & Administrative",
      known_aliases: ["g-and-a"],
    },
  },
];

const DEPARTMENT_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "engineering",
    values: { name: "Engineering", known_aliases: ["eng"] },
  },
  {
    seed_id: "product",
    values: { name: "Product", known_aliases: ["prod"] },
  },
  {
    seed_id: "design",
    values: { name: "Design", known_aliases: ["creative"] },
  },
  {
    seed_id: "sales",
    values: { name: "Sales", known_aliases: ["gtm"] },
  },
  {
    seed_id: "operations",
    values: { name: "Operations", known_aliases: ["ops"] },
  },
];

const LOCATION_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "san_francisco_ca",
    values: { name: "San Francisco, CA", known_aliases: ["SF HQ"] },
  },
  {
    seed_id: "new_york_ny",
    values: { name: "New York, NY", known_aliases: ["NYC"] },
  },
  {
    seed_id: "remote_us",
    values: { name: "Remote (US)", known_aliases: ["Remote - US"] },
  },
  {
    seed_id: "chicago_il",
    values: { name: "Chicago, IL", known_aliases: [] },
  },
  {
    seed_id: "austin_tx",
    values: { name: "Austin, TX", known_aliases: [] },
  },
];

export const lookup_core_blocks: ModelBlock[] = [
  {
    name: "department",
    kind: "lookup",
    label: "Department",
    fields: {
      // Previously essential.
      ...LOOKUP_MODEL_FIELDS,
      // Previously templated.
      lead: { target_model: "employee", label: "Department Lead" },
      executive: { target_model: "employee", label: "Executive Sponsor" },
    },
    seed_rows: DEPARTMENT_SEED_ROWS,
  },
  {
    name: "location",
    kind: "lookup",
    label: "Location",
    fields: {
      // Previously essential.
      ...LOOKUP_MODEL_FIELDS,
      // Previously templated.
      country: { type: "iso_country", label: "Country" },
      geography: { target_model: "geography", label: "Geo / Region" },
      comp_zone: { target_model: "comp_zone", label: "Compensation Zone" },
    },
    seed_rows: LOCATION_SEED_ROWS,
  },
  {
    name: "pnl_category",
    kind: "lookup",
    label: "P&L Category",
    fields: {
      // Previously essential.
      ...LOOKUP_MODEL_FIELDS,
    },
    seed_rows: PNL_CATEGORY_SEED_ROWS,
  },
];

export const department_import_identity_policy = {
  modelId: "department",
  rungs: [
    { fieldId: "name", kind: "name" },
    { fieldId: "name", aliasFieldId: "known_aliases", kind: "alias" },
  ],
} as const satisfies ImportIdentityPolicy;

export const location_import_identity_policy = {
  modelId: "location",
  rungs: [
    { fieldId: "name", kind: "name" },
    { fieldId: "name", aliasFieldId: "known_aliases", kind: "alias" },
  ],
} as const satisfies ImportIdentityPolicy;

export const pnl_category_import_identity_policy = {
  modelId: "pnl_category",
  rungs: [
    { fieldId: "name", kind: "name" },
    { fieldId: "name", aliasFieldId: "known_aliases", kind: "alias" },
  ],
} as const satisfies ImportIdentityPolicy;
