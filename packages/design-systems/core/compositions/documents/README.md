# Document compositions

Import the document kit from `@autograph/compositions`.

## Rich-text editor

`RichTextEditor` is a controlled Markdown editor. The host owns the current
`value` and handles `onChange`.

Pass the last saved Markdown through `baselineValue`. The editor compares its
canonical Markdown with that value and calls `onDirtyChange`.

```tsx
const [value, setValue] = useState("# Notes");
const [savedValue, setSavedValue] = useState(value);

<RichTextEditor
  value={value}
  baselineValue={savedValue}
  onChange={setValue}
  onDirtyChange={setDirty}
  onValidationChange={setValidation}
/>;
```

The editor supports paragraphs, heading levels one through three, ordered
lists, bulleted lists, bold text, italic text, and links.

The editor emits canonical Markdown for this subset. Arbitrary Markdown syntax
falls outside this contract. GFM tables display as ordinary text. Raw HTML
displays as text. Paste always inserts plain text.

The link policy accepts HTTP, HTTPS, email, phone, fragment, and safe relative
URLs. It rejects script URLs, protocol-relative URLs, control characters, and
backslashes.

## Read-only Markdown

Use `MarkdownDocument` to display the supported Markdown subset. It parses
Markdown through the same TipTap schema and link policy as `RichTextEditor` and
renders semantic React elements directly, so `MarkdownDocument`,
`DocumentView`, and `DocumentGenerator` previews render complete HTML during
server-side rendering without a browser DOM.

## Document card and PDF preview

`DocumentCard` displays host-supplied metadata. The host handles open and
download actions. Its `appearance` uses the shared Surface styles and defaults
to `outlined`.

Pass optional PDF metadata through `metadata`. The card displays the page count
and file size as compact facts. It puts the author, subject, creation date, and
modification date in a Details disclosure. Date values are host-formatted
strings. The card does not parse the PDF or infer metadata from the preview URL.

```tsx
<DocumentCard
  title="Item Alpha"
  type="PDF"
  date="2026-09-15"
  status="Ready"
  metadata={{
    author: "A. Example",
    pageCount: 12,
    fileSizeBytes: 2_450_000,
    modifiedAt: "September 15, 2026",
  }}
/>
```

Pass `pdfPreviewUrl` to request a browser-native PDF preview. The preview uses
a sandboxed frame and includes a direct open link. It accepts HTTP, HTTPS,
blob, and safe relative URLs.

Persistence stays host-owned. The host chooses its storage and save workflow
when a product needs them.

## Document view

`DocumentView` displays a read-only document page. The page has a title block,
metadata, a Markdown body and signature blocks. The body uses
`MarkdownDocument`, so it accepts the same subset and link policy. The text
measure is about 68 characters. Print styles hide the actions and the page
chrome.

```tsx
<DocumentView
  eyebrow="Services agreement"
  title="Support services for Acme"
  status={{ label: "Signed", tone: "success" }}
  metadata={[{ id: "reference", label: "Reference", value: "SA-2026-014" }]}
  body={markdown}
  signatures={[{ id: "acme", role: "For Acme", name: "A. Example" }]}
  actions={<Button intent="secondary">Download</Button>}
/>
```

`signedOn` is a host-formatted string in the props. The `document` spec takes a
`YYYY-MM-DD` date, and `DocumentViewComposition` formats it with the spec
locale. `validateDocumentViewSpec` rejects raw HTML, duplicate ids, and any
link that is not relative (`/`, `#`, `?`) or HTTPS.

## Merge templates

`mergeTemplate` fills `{{field_id}}` tokens in a Markdown template. It escapes
every value, so a value cannot add a link, a heading, a list or HTML. It never
merges tokens that appear inside a value.

Each field has a type: `text`, `textarea`, `number`, `currency`, `percent`,
`date` or `select`. The merge formats values with `Intl`, in `en-US` by
default:

1. A currency field uses its ISO 4217 code. USD is the default.
2. A percent value of `5` becomes `5%`.
3. A date value is `YYYY-MM-DD` and becomes a long date.
4. A select value becomes its option label.

An empty field becomes the escaped text `[Label]`. An unknown token stays as
escaped literal text. The result lists `used`, `unknown`, `missing`,
`missingRequired` and `invalid` field ids. `complete` is true when every
required field has a valid value.

## Document generator

`DocumentGenerator` puts a field form beside a live `DocumentView` preview. The
preview highlights each unfilled field. Click or press Enter on a highlight to
move focus to its form control. The form footer lists the fields that still
need a value, then shows the host actions.

The host receives the filled Markdown and the merge report through `onChange`.
Pass `actions` as a function to enable a button only when `result.complete` is
true. In a narrow container, a Form and Preview switch replaces the two
columns.

```tsx
<DocumentGenerator
  template={template}
  fields={fields}
  defaultValues={{ client_name: "Acme" }}
  document={{ title: "Support services", signatures }}
  onChange={setResult}
  actions={(result) => (
    <Button intent="primary" disabled={!result.complete}>
      Generate
    </Button>
  )}
/>
```

The `document_generator` spec holds the template, the typed fields with
optional seed values, the document header, and optional actions.
`validateDocumentGeneratorSpec` rejects undeclared tokens, tokens inside a
link, raw HTML, unsafe links, duplicate ids and values that do not fit their
field type. `DocumentGeneratorComposition` renders spec actions only when the
host passes `onAction`. An action with `requiresComplete` stays disabled until
the result is complete.
