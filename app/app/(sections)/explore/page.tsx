import { canvas } from "../../data/canvas";
import { HistoryScrubber } from "../../../features/explore/history-scrubber";
import { OpenToday } from "../../workspace/local-day";
import { displayValue } from "../../../features/explore/display-value";
import Link from "next/link";
import type { SchemaAuthorizationGrant } from "arrusted";
import type { DataDefinition, DataField, DataContext } from "arrusted/data";
import artifact from "../../../.generated/release/app-artifact.json";
import {
  detailGroups,
  exploreReader,
  recordName,
  resultLimit,
} from "../../../features/explore/records";
import {
  calendarDate,
  exploreUrl,
  linkedRecords,
  recordEvents,
} from "../../../features/explore/navigation";
import { definition, publishedContext, tableLabel } from "../../data/context";

const schema: DataDefinition = definition;
const { authorization_policy } = artifact.extras as {
  authorization_policy?: { grants?: SchemaAuthorizationGrant[] };
};

async function Value({
  field,
  value,
  context,
  query,
  asOf,
}: {
  field: DataField;
  value: unknown;
  context: DataContext;
  query: string;
  asOf: string;
}) {
  if (
    !value ||
    (Array.isArray(value) && !value.length) ||
    (field.type !== "relation" && field.type !== "relation_list")
  )
    return displayValue(field, value);
  const links = await linkedRecords(schema, context, field, value, asOf);
  return (
    <ul>
      {links.map((link, i) => (
        <li key={link?.id ?? i}>
          {link ? (
            <Link prefetch={false} className="underline" href={exploreUrl(query, asOf, link)}>
              {link.label}
            </Link>
          ) : (
            "Linked record unavailable"
          )}
        </li>
      ))}
    </ul>
  );
}

type Params = Record<string, string | string[] | undefined>;

export default async function Explore({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 200) : "";
  const asOf = calendarDate(params.date);
  if (!asOf)
    return <OpenToday timeZone={definition.defaultTimeZone} invalid={params.date !== undefined} />;
  const context = await publishedContext();
  const read = exploreReader(schema, context, authorization_policy?.grants);
  const model = schema.models.find((m) => m.id === params.model);
  const target =
    model &&
    typeof params.id === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(params.id)
      ? { model: model.id, id: params.id }
      : undefined;
  const date = (
    <form className="my-5 flex flex-wrap items-center gap-3" action="/explore">
      {query && <input type="hidden" name="q" value={query} />}
      {target && (
        <>
          <input type="hidden" name="model" value={target.model} />
          <input type="hidden" name="id" value={target.id} />
        </>
      )}
      <label>
        Published as of{" "}
        <input
          key={asOf}
          type="date"
          name="date"
          min="0001-01-01"
          max="9999-12-31"
          required
          defaultValue={asOf}
          className="rounded border border-[var(--color-border-subtle)] px-2 py-1"
        />
      </label>
      <button className="underline" type="submit">
        View date
      </button>
      <Link className="underline" href={exploreUrl(query, undefined, target)}>
        Today
      </Link>
    </form>
  );
  if (params.model !== undefined || params.id !== undefined) {
    const record = model && target ? (await read(model, asOf, { id: target.id })).at(0) : undefined;
    const events = model && target ? await recordEvents(schema, context, model, target.id) : null;
    const dates = [...new Set(events?.map((event) => event.date))].sort();
    // A change can touch more than this record. Only check the selected day's
    // changes, never every proposal in the history on every navigation.
    const selected = dates.findLast((day) => day <= asOf);
    const changes = new Set(
      events?.filter((event) => event.date === selected).map((event) => event.changeId),
    );
    const reviewable = new Set(
      await Promise.all(
        [...changes].map(async (id) => ((await canvas.canReadChange(id)) ? id : null)),
      ),
    );
    // History may be limited or span a deletion. Only suggest a verified readable day.
    const later = !record && events?.findLast((event) => event.available && event.date > asOf);
    const jump =
      later && model && target && (await read(model, later.date, { id: target.id })).length > 0;
    return (
      <main className="page">
        <Link className="underline" href={exploreUrl(query, asOf)}>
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
                        <Value
                          field={field}
                          value={record.values[field.name]}
                          context={context}
                          query={query}
                          asOf={asOf}
                        />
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
            {date}
            {jump && later ? (
              <p>
                No record to show on {asOf}.{" "}
                <Link className="underline" href={exploreUrl(query, later.date, target)}>
                  View on {later.date}
                </Link>
              </p>
            ) : (
              <p>It may not exist on this date or you may not have access.</p>
            )}
          </>
        )}
        {events && events.length > 0 && (
          <section className="mt-10">
            <h2 className="mb-2 text-lg font-semibold">History</h2>
            <p>
              Choose a date to see the state effective that day.
              {events.length === 50 ? " Showing the latest 50 changes." : ""}
            </p>
            <HistoryScrubber dates={dates} asOf={asOf} />
            <ol className="divide-y divide-[var(--color-border-subtle)]">
              {events.map((event) => (
                <li
                  key={event.version}
                  className="flex flex-wrap items-center justify-between gap-x-4"
                >
                  <Link
                    prefetch={false}
                    href={exploreUrl(query, event.date, target)}
                    aria-current={event.date === selected ? "date" : undefined}
                    className="flex flex-wrap gap-x-6 py-3 hover:underline"
                  >
                    <time dateTime={event.date} className="font-mono">
                      {event.date}
                    </time>
                    {event.label}
                  </Link>
                  {reviewable.has(event.changeId) && (
                    <Link className="underline" prefetch={false} href={`/review/${event.changeId}`}>
                      View change in Review
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </section>
        )}
        {record && events === null && <p className="mt-8">History unavailable for this record.</p>}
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
        <input type="hidden" name="date" value={asOf} />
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
          <Link href={exploreUrl("", asOf)} className="underline">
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
                    href={exploreUrl(query, asOf, { model: model.id, id: row.id })}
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
