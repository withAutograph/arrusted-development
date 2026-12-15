import { LOOKUP_MODEL_FIELDS, type LookupSeedRow, type ModelBlock } from "@domain-libs/_shared";

export const ETHNICITY_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "hispanic",
    values: {
      name: "Hispanic or Latino",
      known_aliases: ["hispanic", "latino"],
    },
  },
  {
    seed_id: "white",
    values: {
      name: "White",
      known_aliases: ["white", "caucasian"],
    },
  },
  {
    seed_id: "asian",
    values: { name: "Asian", known_aliases: ["asian"] },
  },
  {
    seed_id: "black",
    values: {
      name: "Black or African American",
      known_aliases: ["black", "african_american"],
    },
  },
  {
    seed_id: "multiracial",
    values: {
      name: "Two or More Races",
      known_aliases: ["multiracial", "mixed"],
    },
  },
  {
    seed_id: "native",
    values: {
      name: "American Indian or Alaska Native",
      known_aliases: ["native_american", "indigenous", "american_indian", "alaska_native"],
    },
  },
  {
    seed_id: "pacific",
    values: {
      name: "Native Hawaiian or Other Pacific Islander",
      known_aliases: ["pacific_islander", "native_hawaiian"],
    },
  },
];

export const GENDER_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "m",
    values: { name: "Male", known_aliases: ["male", "M"] },
  },
  {
    seed_id: "f",
    values: { name: "Female", known_aliases: ["female", "F"] },
  },
  {
    seed_id: "o",
    values: { name: "Other", known_aliases: ["other", "O"] },
  },
  {
    seed_id: "nb",
    values: {
      name: "Non-binary",
      known_aliases: ["non-binary", "NB"],
    },
  },
  {
    seed_id: "nd",
    values: {
      name: "Not disclosed",
      known_aliases: ["undisclosed", "prefer_not_to_disclose"],
    },
  },
];

export const MARITAL_STATUS_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "single",
    values: { name: "Single", known_aliases: [] },
  },
  {
    seed_id: "married",
    values: { name: "Married", known_aliases: [] },
  },
  {
    seed_id: "divorced",
    values: { name: "Divorced", known_aliases: [] },
  },
  {
    seed_id: "widowed",
    values: { name: "Widowed", known_aliases: [] },
  },
  {
    seed_id: "separated",
    values: { name: "Separated", known_aliases: [] },
  },
  {
    seed_id: "domestic_partnership",
    values: {
      name: "Domestic Partnership",
      known_aliases: ["domestic_partner"],
    },
  },
];

export const WFH_POLICY_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "full_remote",
    values: { name: "Fully Remote", known_aliases: [] },
  },
  {
    seed_id: "hybrid",
    values: {
      name: "Hybrid (2-3 days office)",
      known_aliases: [],
    },
  },
  {
    seed_id: "office",
    values: { name: "Office Required", known_aliases: [] },
  },
  {
    seed_id: "flexible",
    values: { name: "Flexible", known_aliases: [] },
  },
];

export const EMPLOYMENT_TYPE_SEED_ROWS: readonly LookupSeedRow[] = [
  {
    seed_id: "full_time",
    values: {
      name: "Full Time",
      known_aliases: ["full_time", "FT"],
    },
  },
  {
    seed_id: "part_time",
    values: {
      name: "Part Time",
      known_aliases: ["part_time", "PT"],
    },
  },
  {
    seed_id: "intern",
    values: {
      name: "Intern",
      known_aliases: ["intern", "internship"],
    },
  },
  {
    seed_id: "temp",
    values: {
      name: "Temporary",
      known_aliases: ["temporary", "temp"],
    },
  },
];

export const lookup_employee_profile_blocks: ModelBlock[] = [
  {
    name: "entity",
    kind: "lookup",
    label: "Entity",
    fields: {
      // Previously essential.
      ...LOOKUP_MODEL_FIELDS,
      entity_name: { type: "text", label: "Legal Name" },
      // Previously templated.
      parent_entity: { target_model: "entity", label: "Parent" },
    },
  },
];

export const lookup_employee_workforce_blocks: ModelBlock[] = [];
