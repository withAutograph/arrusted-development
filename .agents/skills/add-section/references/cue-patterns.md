# CUE patterns for `schema/app.cue`

The shapes below follow `schema/app.cue` and `#AppManifest` /
`#ModelManifest` / `#FieldManifest` in
`node_modules/arrusted/assets/app-manifest.cue`. When in doubt, read that file;
compiler errors are the final word.

## The file

```cue
package schema

manifest: #AppManifest & {
	app_id: "starter"
	customer_id: "starter"
	version: "v1"
	label: "Starter"
	models: [
		{id: "note", kind: "entity", label: "Note", fields: [
			{id: "title", label: "Title", type: "text", required: true},
			{id: "body", label: "Body", type: "text"},
		]},
		// add new models here
	]
}
```

Never change `app_id` or `customer_id`: the migrator refuses a change of
application or organization identity. When adding an `authorization:` block,
every role that writes a field must include `$id` and every written field in
`read_fields` (`write ⊆ read`, and `delete` requires `read` on all non-null
predecessor fields), and `$historyActorId` / `$historyNotes` on `'history'`
grants control visibility of change-set and thread metadata.

Field types: `text`, `number`, `bool`, `date`, `datetime`, `relation`,
`text_list`, `enum`, `json`, `iso_country`, `iso_currency`, `money_rate`,
`known_aliases`. A model's `kind` is `entity` (ordinary records) or `lookup`
(a small reference list).

Reserved field IDs (cannot be used as a declared field `id`): `id`, `record_id`,
`app_id`, `customer_id`, `stage`, `effective_start`, `effective_end`,
`change_set_id`, `created_at`, `applied_at`, `tombstones_record`,
`untombstones_record`, `custom_fields`, `metadata`, `many_relations`,
`provenance`.

## A new table with links and a choice list

```cue
{
	id: "person", kind: "entity", label: "Person"
	display_field_id: "name"
	fields: [
		{id: "name", label: "Name", type: "text", required: true},
	]
},
{
	id: "company", kind: "entity", label: "Company"
	display_field_id: "name"
	fields: [
		{id: "name", label: "Name", type: "text", required: true},
		{id: "website", label: "Website", type: "text"},
	]
},
{
	id: "deal", kind: "entity", label: "Deal"
	display_field_id: "name"
	fields: [
		{id: "name", label: "Deal name", type: "text", required: true},
		{id: "company", label: "Company", type: "relation", target_model: "company", required: true},
		{id: "owner", label: "Owner", type: "relation", target_model: "person"},
		{id: "amount", label: "Amount", type: "number"},
		{id: "pipeline_stage", label: "Stage", type: "enum", required: true, option_set: [
			{id: "lead", label: "Lead"},
			{id: "qualified", label: "Qualified"},
			{id: "proposal", label: "Proposal"},
			{id: "won", label: "Won"},
			{id: "lost", label: "Lost"},
		]},
	]
},
```

Required fields are allowed on a **new** table. On an existing table, new
fields must be optional.

## Add an optional field to an existing table

```cue
{id: "source", label: "Source", type: "text"},
```

## Rename a field (public name, immutable id)

```cue
// before: {id: "amount", label: "Amount", type: "number"}
{id: "amount", name: "value", label: "Value", type: "number"},
```

The `id` never changes. `name` is the new public name used by generated
operations, Canvas and Claude; the previous name remains a read alias. Update
custom pages to the new name (`bun run check` finds them). After another rename,
retain all earlier public names explicitly, including when renaming back:

```cue
{id: "amount", name: "total", aliases: ["value"], label: "Total", type: "number"},
```

Tables use the same `name` and `aliases` properties while keeping their stable
`id`. For a choice option, keep its `id`, update its `label` and retain earlier
labels in `aliases`, for example `{id: "open", label: "Ready", aliases: ["Open"]}`.

To make an existing optional field required or unique, set `required: true` or
`is_unique: true` and rehearse. The migration reports failing row ids. Fill or
correct those rows through ordinary writes before retrying; archived history
is kept. A newly added field must first be optional.

## Retire a field

Delete its entry from `fields`. The migrator retires it: hidden from Canvas and
generated operations, its historical data kept in the database. Reusing an
archived ID, name or alias is refused. Give the new field a different ID and name.

## Type change: never in place

```cue
// amount stays a number. Add a new field with its own id:
{id: "amount_text", name: "value_text", label: "Value (text)", type: "text"},
```

Make it live, copy values through the generated operations, switch pages, then
delete the old field's entry to retire it. Reusing a retired field's `id` with
a different type is also refused.

## Several choices from a managed set (`many_relations` + `lookup`)

An `enum` stores one option, and `text_list` stores unchecked strings without
labels or retirement. When a record needs several choices that can be filtered,
renamed, searched, or retired (for example tags, categories, or preferred
channels), declare a `kind: "lookup"` model and link to it with `many_relations`:

```cue
{
	id: "channel", kind: "lookup", label: "Channel"
	display_field_id: "name"
	fields: [
		{id: "name", label: "Name", type: "text", required: true},
		{id: "known_aliases", label: "Aliases", type: "known_aliases"},
	]
},
{
	id: "contact", kind: "entity", label: "Contact"
	display_field_id: "name"
	fields: [
		{id: "name", label: "Name", type: "text", required: true},
	]
	many_relations: [
		{id: "preferred_channels", label: "Preferred channels", target_model: "channel"},
	]
},
```

Writes pass an array of canonical references (`{ type: "record_id", value }`),
generated records, or pending creates (for a new channel, submit the pending
`channel.writes.create(...)` together with the contact write in one
`operations.apply` call; `lookup_or_create` is not accepted inside
`many_relations` arrays). On policy-enabled schemas, include
`"preferred_channels"` in `read_relations` and `write_fields`.

## `known_aliases` on `lookup` vs `entity` models

- Values are `string[]` (`known_aliases` is not supported on custom fields).
- **`kind: "lookup"`:** normalized display names are unique across concurrent
  active records via the effective-dated unique projection index (no permanent
  reservation). Normalized `known_aliases` must be case-insensitively unique
  within a record and across records of that lookup model: reusing an alias
  currently active on another record fails with `lookup_alias_collision`, and
  claiming an alias previously removed from another record (without an explicit
  transfer) fails with `lookup_alias_reserved`. `lookup_or_create` matches
  unique normalized display names and `known_aliases`.
- **`kind: "entity"`:** values are stored as supplied with no automatic
  deduplication or cross-record uniqueness enforcement.
- **Both kinds:** `search: { query, fields }` indexes `known_aliases`; renaming
  a record does **not** automatically add the previous name to `known_aliases`;
  and `arrusted/import` CSV `matchBy` and `relationLookup` match scalar fields
  and do not automatically match `known_aliases`.

## Starter blueprints from `withAutograph/model-home`

Reusable standalone `#AppManifest` CUE domain blueprints and an optional
`catalog.json` are published at
[`withAutograph/model-home`](https://github.com/withAutograph/model-home):

- **Blueprints (`schemas/<domain>.cue`):** `accounting`, `compensation`,
  `contractor`, `employee`, `org-assignment`, `position`, `recruiting`,
  `requisition`, `revenue`, `shared-lookups`, `vendor`
- **Raw URLs:**
  - `https://raw.githubusercontent.com/withAutograph/model-home/main/schemas/<domain>.cue`
  - `https://raw.githubusercontent.com/withAutograph/model-home/main/catalog.json`

When a starter fits:

- fetch or inspect the closest `schemas/<domain>.cue` (or `catalog.json`);
- write a normal model in `schema/app.cue` whose fields reuse the starter's
  field `id`, `label` and `type` for the fields this workflow needs, plus the
  builder's own fields (if a schema references `domain_catalog` directly, pass
  `--catalog`, set `ARRUSTED_CATALOG_PATH`, or place `catalog.json` beside
  `schema/app.cue` — note that `--catalog` overrides `ARRUSTED_CATALOG_PATH`,
  which overrides a local `catalog.json`, so unset `ARRUSTED_CATALOG_PATH` when
  relying on a local file);
- tell the builder it is modeled on the starter rather than linked to it.

Do not write a new CUE lowering for catalog selections as part of a section
change.
