import Link from "next/link";
import type { SchemaAuthorizationGrant } from "arrusted";
import type { DataDefinition, DataField } from "arrusted/data";
import artifact from "../../../.generated/release/app-artifact.json";
import {
  detailGroups,
  exploreReader,
  recordName,
  resultLimit,
} from "../../../features/explore/records";
import { definition, publishedContext, tableLabel } from "../../data/canvas";

const schema: DataDefinition = definition;
const { authorization_policy } = artifact.extras as {
  authorization_policy?: { grants?: SchemaAuthorizationGrant[] };
};

function displayValue(field: DataField, value: unknown) {
  if (value == null || value === "" || (Array.isArray(value) && !value.length))
    return <span className="text-[var(--color-text-muted)]">Empty</span>;
  if (field.type === "relation" || field.type === "relation_list") {
    const count = Array.isArray(value) ? value.length : 1;
    return count === 1 ? "1 linked record" : count + " linked records";
  }
  if (field.type === "enum")
    return String(field.option_set?.find((option) => option.id === value)?.label ?? value);
  if (field.type === "money_rate") {
    const { amount, currency, period } = value as {
      amount: string;
      currency: string;
      period: string;
    };
    return [amount, currency, period].join(" ");
  }
  if (field.type === "json") return JSON.stringify(value, null, 2);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

type Params = Record<string, string | string[] | undefined>;

export default async function Explore({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 200) : "";
  const asOf = new Date().toISOString().slice(0, 10);
  const read = exploreReader(schema, await publishedContext(), authorization_policy?.grants);
  const date = (
    <p>
      Published records as of <time dateTime={asOf}>{asOf}</time> · UTC
    </p>
  );
  if (params.model !== undefined || params.id !== undefined) {
    const model = schema.models.find((m) => m.id === params.model);
    const id = params.id;
    const [record] =
      model && typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
        ? await read(model, asOf, { id })
        : [];
    return (
      <main className="page">
        <Link
          className="underline"
          href={query ? "/explore?" + new URLSearchParams({ q: query }) : "/explore"}
        >
          ← Back to results
        </Link>
        {model && record ? (
          <>
            <div className="mt-8 font-medium">{tableLabel(model)}</div>
            <h1 className="wrap-anywhere">{recordName(model, record)}</h1>
            {date}
            {detailGroups(model, record).map((group) => (
              <section className="mt-8" key={group.id}>
                <h2 className="mb-3 text-lg font-semibold">{group.label}</h2>
                <dl className="divide-y divide-[var(--color-border-subtle)] rounded-[var(--radius-panel)] bg-[var(--color-bg-surface)] px-5">
                  {group.fields.map((field) => (
                    <div
                      key={field.id}
                      className="grid gap-2 py-4 wrap-anywhere sm:grid-cols-[1fr_2fr]"
                    >
                      <dt className="text-[var(--color-text-muted)]">
                        {String(field.label ?? field.name)}
                      </dt>
                      <dd className="whitespace-pre-wrap">
                        {displayValue(field, record.values[field.name])}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </>
        ) : (
          <>
            <h1>Record unavailable</h1>
            <p>It may no longer exist or you may not have access.</p>
          </>
        )}
      </main>
    );
  }

  const results = await Promise.all(
    schema.models.map(async (model) => ({ model, rows: await read(model, asOf, { query }) })),
  );
  return (
    <main className="page">
      <h1>Explore</h1>
      {date}
      <form role="search" action="/explore" className="flex items-center gap-3">
        <input
          type="search"
          name="q"
          defaultValue={query}
          maxLength={200}
          aria-label="Search across tables"
          placeholder="Search across tables"
          className="min-w-0 flex-1 rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-4 py-2.5"
        />
        <button type="submit" className="primary">
          Search
        </button>
        {query && (
          <Link href="/explore" className="underline">
            Clear
          </Link>
        )}
      </form>
      {results.every((result) => !result.rows.length) && (
        <p className="mt-8">
          {query ? "No matching records. Try a different search." : "No published records to show."}
        </p>
      )}
      {results.map(({ model, rows }) =>
        rows.length ? (
          <section className="mt-8" key={model.id}>
            <h2 className="mb-3 text-lg font-semibold">{tableLabel(model)}</h2>
            <ul className="session-list">
              {rows.slice(0, resultLimit).map((row) => (
                <li key={row.id}>
                  <Link
                    prefetch={false}
                    className="wrap-anywhere hover:underline"
                    href={
                      "/explore?" + new URLSearchParams({ q: query, model: model.id, id: row.id })
                    }
                  >
                    {recordName(model, row)} <span aria-hidden="true">→</span>
                  </Link>
                </li>
              ))}
            </ul>
            {rows.length > resultLimit && (
              <p className="mt-3">
                Showing the first {resultLimit} records. Refine your search to narrow the results.
              </p>
            )}
          </section>
        ) : null,
      )}
    </main>
  );
}
