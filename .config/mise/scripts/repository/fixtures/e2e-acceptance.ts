export type AcceptanceCsvImportSpec = {
  /** Target model id in the compiled v1 schema. */
  table: string;
  /** Logical source label passed to `importRecords()`. */
  source: string;
  /** Unique field id used for idempotent upsert matching. */
  matchBy: string;
  /** Initial CSV payload (header + data rows). */
  initialCsv: string;
  /** Column header -> schema field id mapping. */
  columns: Record<string, string>;
  /** Expected number of rows created by the initial import. */
  expectedInitialCount: number;
  /** Follow-up CSV updating one existing row and adding one new row. */
  upsertCsv: string;
  /** Expected number of rows in the upsert batch. */
  expectedUpsertBatchCount: number;
  /** Expected total active rows in the table after both imports. */
  expectedTotalAfterUpsert: number;
  /** Unique key value of the row updated in place by `upsertCsv`. */
  updatedMatchValue: string;
  /** Field values expected on the matched row after `upsertCsv` completes. */
  expectedUpdatedFields: Record<string, unknown>;
  /** CSV with an unexpected column to verify `needs_mapping` drift detection. */
  driftCsv: string;
  /** Expected unmapped column reported by drift detection. */
  expectedDriftColumn: string;
};

export type AcceptanceScenario = {
  id: "sales-crm" | "two-shop-bakery";
  name: string;
  appId: string;
  brief: string;
  v1Schema: string;
  v2Schema: string;
  v1Models: string[];
  v2AddedModel: string;
  v2AddedField: { model: string; field: string };
  liveDomainKeywords: string[];
  overviewPageTsx: string;
  customSectionPath: string;
  customSectionPageTsx: string;
  csvImport: AcceptanceCsvImportSpec;
};

export const ACCEPTANCE_SCENARIOS: readonly AcceptanceScenario[] = [
  {
    id: "sales-crm",
    name: "Sales CRM",
    appId: "sales_crm",
    brief:
      "Build a lightweight Sales CRM for a small B2B team to track companies, contacts, and deals across pipeline stages, import companies from CSV with domain deduplication, and review pipeline value on a custom overview page.",
    v1Models: ["company", "contact", "deal"],
    v2AddedModel: "activity",
    v2AddedField: { model: "deal", field: "lead_source" },
    liveDomainKeywords: ["company", "account", "contact", "deal", "opportunity", "lead", "pipeline"],
    v1Schema: `package schema

manifest: #AppManifest & {
\tapp_id: "sales_crm"
\tcustomer_id: "sales_crm"
\tversion: "v1"
\tlabel: "Sales CRM"
\tmodels: [
\t\t{
\t\t\tid: "company"
\t\t\tkind: "entity"
\t\t\tlabel: "Company"
\t\t\tfields: [
\t\t\t\t{id: "name", label: "Name", type: "text", required: true},
\t\t\t\t{id: "domain", label: "Domain", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "industry", label: "Industry", type: "text"},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "contact"
\t\t\tkind: "entity"
\t\t\tlabel: "Contact"
\t\t\tfields: [
\t\t\t\t{id: "full_name", label: "Full Name", type: "text", required: true},
\t\t\t\t{id: "email", label: "Email", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "company", label: "Company", type: "relation", target_model: "company", required: true},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "deal"
\t\t\tkind: "entity"
\t\t\tlabel: "Deal"
\t\t\tfields: [
\t\t\t\t{id: "title", label: "Title", type: "text", required: true},
\t\t\t\t{id: "company", label: "Company", type: "relation", target_model: "company", required: true},
\t\t\t\t{id: "deal_stage", label: "Deal Stage", type: "text", required: true},
\t\t\t\t{id: "amount_cents", label: "Amount (cents)", type: "number"},
\t\t\t]
\t\t},
\t]
}
`,
    v2Schema: `package schema

manifest: #AppManifest & {
\tapp_id: "sales_crm"
\tcustomer_id: "sales_crm"
\tversion: "v2"
\tlabel: "Sales CRM"
\tmodels: [
\t\t{
\t\t\tid: "company"
\t\t\tkind: "entity"
\t\t\tlabel: "Company"
\t\t\tfields: [
\t\t\t\t{id: "name", label: "Name", type: "text", required: true},
\t\t\t\t{id: "domain", label: "Domain", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "industry", label: "Industry", type: "text"},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "contact"
\t\t\tkind: "entity"
\t\t\tlabel: "Contact"
\t\t\tfields: [
\t\t\t\t{id: "full_name", label: "Full Name", type: "text", required: true},
\t\t\t\t{id: "email", label: "Email", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "company", label: "Company", type: "relation", target_model: "company", required: true},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "deal"
\t\t\tkind: "entity"
\t\t\tlabel: "Deal"
\t\t\tfields: [
\t\t\t\t{id: "title", label: "Title", type: "text", required: true},
\t\t\t\t{id: "company", label: "Company", type: "relation", target_model: "company", required: true},
\t\t\t\t{id: "deal_stage", label: "Deal Stage", type: "text", required: true},
\t\t\t\t{id: "amount_cents", label: "Amount (cents)", type: "number"},
\t\t\t\t{id: "lead_source", label: "Lead Source", type: "text"},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "activity"
\t\t\tkind: "entity"
\t\t\tlabel: "Activity"
\t\t\tfields: [
\t\t\t\t{id: "subject", label: "Subject", type: "text", required: true},
\t\t\t\t{id: "deal", label: "Deal", type: "relation", target_model: "deal", required: true},
\t\t\t\t{id: "occurred_on", label: "Occurred On", type: "date"},
\t\t\t]
\t\t},
\t]
}
`,
    overviewPageTsx: `import { Suspense } from "react";
import Link from "next/link";
import { canvas } from "../../data/canvas";

async function Overview() {
  const sessions = await canvas.sessions.list();
  return (
    <main className="page">
      <h1>Sales CRM Overview</h1>
      <p>Active working sessions: {sessions.length}</p>
      <nav>
        <Link href="/tables/company">Companies</Link>
        <Link href="/tables/contact">Contacts</Link>
        <Link href="/tables/deal">Deals</Link>
        <Link href="/pipeline">Pipeline</Link>
      </nav>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p>Loading Sales CRM…</p>}>
      <Overview />
    </Suspense>
  );
}
`,
    customSectionPath: "app/(sections)/pipeline/page.tsx",
    customSectionPageTsx: `import { Suspense } from "react";
import Link from "next/link";
import { createOperations } from "../../../.generated/release/data-operations";
import { withActionData } from "../../data/canvas";

async function PipelineSummary() {
  const asOf = new Date().toISOString().slice(0, 10);
  const deals = await withActionData(async (context) => {
    const ops = createOperations(context);
    return await ops.deal.list({ asOf });
  });
  return (
    <main className="page">
      <h1>Pipeline</h1>
      <p>Open deals tracked: {deals.length}</p>
      <Link href="/tables/deal">Open Deals in Canvas</Link>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p>Loading pipeline…</p>}>
      <PipelineSummary />
    </Suspense>
  );
}
`,
    csvImport: {
      table: "company",
      source: "crm_companies_csv",
      matchBy: "domain",
      columns: {
        "Company Name": "name",
        Domain: "domain",
        Industry: "industry",
      },
      initialCsv: [
        "Company Name,Domain,Industry",
        "Acme Logistics,acme.example,Supply Chain",
        "Northwind Energy,northwind.example,Renewables",
        "Solstice Bio,solstice.example,Biotech",
      ].join("\n"),
      expectedInitialCount: 3,
      upsertCsv: [
        "Company Name,Domain,Industry",
        "Acme Global Logistics,acme.example,Supply Chain",
        "Cedar Robotics,cedar.example,Automation",
      ].join("\n"),
      expectedUpsertBatchCount: 2,
      expectedTotalAfterUpsert: 4,
      updatedMatchValue: "acme.example",
      expectedUpdatedFields: { name: "Acme Global Logistics", industry: "Supply Chain" },
      driftCsv: [
        "Company Name,Domain,Industry,Account Tier",
        "Vanguard Cloud,vanguard.example,Infrastructure,Enterprise",
      ].join("\n"),
      expectedDriftColumn: "Account Tier",
    },
  },
  {
    id: "two-shop-bakery",
    name: "Two-Shop Bakery",
    appId: "two_shop_bakery",
    brief:
      "Build an operations app for a Two-Shop Bakery to manage its two retail shops, pastry product catalog, and daily shop orders, import products from CSV keyed by SKU, and track daily production across both locations.",
    v1Models: ["shop", "product", "daily_order"],
    v2AddedModel: "ingredient_batch",
    v2AddedField: { model: "product", field: "allergens" },
    liveDomainKeywords: ["shop", "store", "location", "product", "pastry", "item", "order", "bake"],
    v1Schema: `package schema

manifest: #AppManifest & {
\tapp_id: "two_shop_bakery"
\tcustomer_id: "two_shop_bakery"
\tversion: "v1"
\tlabel: "Two-Shop Bakery"
\tmodels: [
\t\t{
\t\t\tid: "shop"
\t\t\tkind: "entity"
\t\t\tlabel: "Shop"
\t\t\tfields: [
\t\t\t\t{id: "code", label: "Code", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "name", label: "Name", type: "text", required: true},
\t\t\t\t{id: "city", label: "City", type: "text", required: true},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "product"
\t\t\tkind: "entity"
\t\t\tlabel: "Product"
\t\t\tfields: [
\t\t\t\t{id: "sku", label: "SKU", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "name", label: "Name", type: "text", required: true},
\t\t\t\t{id: "unit_price_cents", label: "Unit Price (cents)", type: "number", required: true},
\t\t\t\t{id: "category", label: "Category", type: "text"},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "daily_order"
\t\t\tkind: "entity"
\t\t\tlabel: "Daily Order"
\t\t\tfields: [
\t\t\t\t{id: "order_code", label: "Order Code", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "shop", label: "Shop", type: "relation", target_model: "shop", required: true},
\t\t\t\t{id: "product", label: "Product", type: "relation", target_model: "product", required: true},
\t\t\t\t{id: "quantity", label: "Quantity", type: "number", required: true},
\t\t\t\t{id: "order_date", label: "Order Date", type: "date", required: true},
\t\t\t]
\t\t},
\t]
}
`,
    v2Schema: `package schema

manifest: #AppManifest & {
\tapp_id: "two_shop_bakery"
\tcustomer_id: "two_shop_bakery"
\tversion: "v2"
\tlabel: "Two-Shop Bakery"
\tmodels: [
\t\t{
\t\t\tid: "shop"
\t\t\tkind: "entity"
\t\t\tlabel: "Shop"
\t\t\tfields: [
\t\t\t\t{id: "code", label: "Code", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "name", label: "Name", type: "text", required: true},
\t\t\t\t{id: "city", label: "City", type: "text", required: true},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "product"
\t\t\tkind: "entity"
\t\t\tlabel: "Product"
\t\t\tfields: [
\t\t\t\t{id: "sku", label: "SKU", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "name", label: "Name", type: "text", required: true},
\t\t\t\t{id: "unit_price_cents", label: "Unit Price (cents)", type: "number", required: true},
\t\t\t\t{id: "category", label: "Category", type: "text"},
\t\t\t\t{id: "allergens", label: "Allergens", type: "text"},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "daily_order"
\t\t\tkind: "entity"
\t\t\tlabel: "Daily Order"
\t\t\tfields: [
\t\t\t\t{id: "order_code", label: "Order Code", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "shop", label: "Shop", type: "relation", target_model: "shop", required: true},
\t\t\t\t{id: "product", label: "Product", type: "relation", target_model: "product", required: true},
\t\t\t\t{id: "quantity", label: "Quantity", type: "number", required: true},
\t\t\t\t{id: "order_date", label: "Order Date", type: "date", required: true},
\t\t\t]
\t\t},
\t\t{
\t\t\tid: "ingredient_batch"
\t\t\tkind: "entity"
\t\t\tlabel: "Ingredient Batch"
\t\t\tfields: [
\t\t\t\t{id: "lot_code", label: "Lot Code", type: "text", required: true, is_unique: true},
\t\t\t\t{id: "shop", label: "Shop", type: "relation", target_model: "shop", required: true},
\t\t\t\t{id: "ingredient_name", label: "Ingredient", type: "text", required: true},
\t\t\t\t{id: "quantity_grams", label: "Quantity (g)", type: "number", required: true},
\t\t\t]
\t\t},
\t]
}
`,
    overviewPageTsx: `import { Suspense } from "react";
import Link from "next/link";
import { canvas } from "../../data/canvas";

async function Overview() {
  const sessions = await canvas.sessions.list();
  return (
    <main className="page">
      <h1>Two-Shop Bakery Overview</h1>
      <p>Active working sessions: {sessions.length}</p>
      <nav>
        <Link href="/tables/shop">Shops</Link>
        <Link href="/tables/product">Products</Link>
        <Link href="/tables/daily_order">Daily Orders</Link>
        <Link href="/production">Production</Link>
      </nav>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p>Loading Two-Shop Bakery…</p>}>
      <Overview />
    </Suspense>
  );
}
`,
    customSectionPath: "app/(sections)/production/page.tsx",
    customSectionPageTsx: `import { Suspense } from "react";
import Link from "next/link";
import { createOperations } from "../../../.generated/release/data-operations";
import { withActionData } from "../../data/canvas";

async function ProductionSummary() {
  const asOf = new Date().toISOString().slice(0, 10);
  const products = await withActionData(async (context) => {
    const ops = createOperations(context);
    return await ops.product.list({ asOf });
  });
  return (
    <main className="page">
      <h1>Daily Production</h1>
      <p>Catalog products tracked: {products.length}</p>
      <Link href="/tables/daily_order">Open Daily Orders in Canvas</Link>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p>Loading daily production…</p>}>
      <ProductionSummary />
    </Suspense>
  );
}
`,
    csvImport: {
      table: "product",
      source: "bakery_products_csv",
      matchBy: "sku",
      columns: {
        SKU: "sku",
        "Product Name": "name",
        "Price Cents": "unit_price_cents",
        Category: "category",
      },
      initialCsv: [
        "SKU,Product Name,Price Cents,Category",
        "CROI-01,Butter Croissant,450,Viennoiserie",
        "SOUR-01,Country Sourdough Loaf,900,Bread",
        "KOUIG-01,Kouign-Amann,525,Viennoiserie",
      ].join("\n"),
      expectedInitialCount: 3,
      upsertCsv: [
        "SKU,Product Name,Price Cents,Category",
        "CROI-01,Cultured Butter Croissant,475,Viennoiserie",
        "CARD-01,Cardamom Bun,500,Viennoiserie",
      ].join("\n"),
      expectedUpsertBatchCount: 2,
      expectedTotalAfterUpsert: 4,
      updatedMatchValue: "CROI-01",
      expectedUpdatedFields: { name: "Cultured Butter Croissant", unit_price_cents: 475 },
      driftCsv: [
        "SKU,Product Name,Price Cents,Category,Bake Temp F",
        "BAGU-01,Baguette Tradition,425,Bread,475",
      ].join("\n"),
      expectedDriftColumn: "Bake Temp F",
    },
  },
];

export function getAcceptanceScenario(id: string): AcceptanceScenario | undefined {
  return ACCEPTANCE_SCENARIOS.find((scenario) => scenario.id === id);
}
