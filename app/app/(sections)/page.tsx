import { Suspense } from "react";
import Link from "next/link";
import { canvas } from "../data/canvas";
import { definition, tableLabel } from "../data/context";
import { NewSession } from "../workspace/new-session";
import { TableDirectory } from "./table-directory";
async function Sessions() {
  const sessions = await canvas.sessions.list();
  return (
    <div className="session-list">
      {sessions.length === 0 ? (
        <p>No sessions yet. Open a table to begin.</p>
      ) : (
        sessions.map((session) => (
          <Link key={session.id} href={`/starter/${session.id}`}>
            <strong>{session.title}</strong>
            <br />
            <small>As of {session.asOf}</small>
          </Link>
        ))
      )}
    </div>
  );
}
export default function Home() {
  return (
    <main className="page">
      <h1>Your tables</h1>
      <p>
        Open a table to work with records. Changes stay in a session until you review and save them.
      </p>
      <TableDirectory
        tables={definition.models.map((model) => ({ id: model.id, label: tableLabel(model) }))}
      />
      <NewSession title="All tables" timeZone={definition.defaultTimeZone} />
      <h2>Recent sessions</h2>
      <Suspense fallback={<p>Loading sessions…</p>}>
        <Sessions />
      </Suspense>
    </main>
  );
}
