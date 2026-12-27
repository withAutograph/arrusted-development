import { Suspense } from "react";
import Link from "next/link";
import { canvas } from "../../data/canvas";
import { definition, tableLabel } from "../../data/context";

async function Overview() {
  const sessions = await canvas.sessions.list();
  return (
    <main className="page">
      <h1>Overview</h1>
      <p>
        You have {sessions.length} working {sessions.length === 1 ? "session" : "sessions"}. Each
        keeps its own date, scope and changes ready for review.
      </p>
      <h2>Add records</h2>
      <nav aria-label="Tables for record entry" className="table-links">
        {definition.models.map((model) => (
          <Link key={model.id} href={`/tables/${model.id}`}>
            {tableLabel(model)}
          </Link>
        ))}
      </nav>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p>Loading overview…</p>}>
      <Overview />
    </Suspense>
  );
}
