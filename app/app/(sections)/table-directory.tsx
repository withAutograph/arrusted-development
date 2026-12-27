"use client";

import { useState } from "react";
import Link from "next/link";

export function TableDirectory({ tables }: { tables: { id: string; label: string }[] }) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const matches = tables.filter((table) => table.label.toLowerCase().includes(search));
  const count =
    matches.length === tables.length ? tables.length : `${matches.length} of ${tables.length}`;

  return (
    <>
      <div className="table-search" role="search">
        <label>
          Search tables
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <span role="status">
          {count} {tables.length === 1 ? "table" : "tables"}
        </span>
      </div>
      {matches.length ? (
        <ul className="table-links" role="list">
          {matches.map((table) => (
            <li key={table.id}>
              <Link href={`/tables/${table.id}`} prefetch={false}>
                {table.label}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>{search ? "No tables match your search." : "No tables to show."}</p>
      )}
    </>
  );
}
