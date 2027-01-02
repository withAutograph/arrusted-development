import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { toMarkdown } from "../src/markdown";
import { MarkdownDocument } from "../src/ui/documents";

function renderDocument(value: string): string {
  return renderToStaticMarkup(createElement(MarkdownDocument, { value }));
}

test("converts email structure to text and formatting supported by the document viewer", () => {
  const markdown = toMarkdown({
    html: `<!doctype html><html><head><title>Email</title></head><body>
      <table role="presentation"><tr><td>
      <h2>Invoice &amp; due</h2>
      <div>Hello <strong>team</strong><br>Amount below.</div>
      <ul><li>First <em>item</em></li><li>Next<ol><li>Review</li><li>Pay</li></ol></li></ul>
      <table><tr><th>Item</th><th>Total</th></tr><tr><td>Work</td><td>$17</td></tr></table>
      </td></tr></table></body></html>`,
    text: "Plain alternative",
  });
  const document = renderDocument(markdown);
  expect(document).toContain("<h2>Invoice &amp; due</h2>");
  expect(document).toContain("<p>Hello <strong>team</strong></p><p>Amount below.</p>");
  expect(document).toContain(
    "<ul><li><p>First <em>item</em></p></li><li><p>Next</p><ol><li><p>Review</p></li><li><p>Pay</p></li></ol></li></ul>",
  );
  expect(document).toContain("<p>Item | Total</p><p>Work | $17</p>");
  expect(document).not.toContain("Plain alternative");
});

test("retains safe link destinations and drops active content and images", () => {
  const markdown = toMarkdown({
    html: `<p><a href="https://example.test/pack(2)?one=1&amp;two=2">Packet</a>
      <a href="/attachments">Attachments</a>
      <a href="java&#x09;script:alert(1)">Unsafe link label</a>
      <a href="//example.test/remote">Protocol-relative link label</a>
      <img src="https://example.test/pixel.gif" onload="run()"></p>
      <script>script contents</script><style>style contents</style>`,
  });
  const document = renderDocument(markdown);
  expect(document).toContain('href="https://example.test/pack%282%29?one=1&amp;two=2">Packet</a>');
  expect(document).toContain('href="/attachments">Attachments</a>');
  expect(document).toContain("Unsafe link label Protocol-relative link label");
  expect(document.match(/<a /g)).toHaveLength(2);
  expect(markdown).not.toMatch(/pixel\.gif|script contents|style contents|run\(\)/);
});

test("preserves literal plain text when HTML has no readable body", () => {
  const markdown = toMarkdown({
    html: '<script>ignored</script><img src="https://example.test/pixel.gif">',
    text: "# Reminder\r\n1. *literal* [link](https://example.test)\r\n<figure> &copy;",
  });
  expect(renderDocument(markdown)).toContain(
    "<p># Reminder</p><p>1. *literal* [link](https://example.test)</p><p>&lt;figure&gt; &amp;copy;</p>",
  );
  expect(toMarkdown({})).toBe("");
});

test("a multi-line link emits one destination and keeps every line", () => {
  const markdown = toMarkdown({
    html: '<a href="https://example.test/details">Details<br>Second line<br>Last line</a>',
  });
  expect(markdown).toBe("[Details](https://example.test/details)\n\nSecond line\n\nLast line");
});

test("preformatted message rows remain separate in the viewer", () => {
  const body = toMarkdown({ html: "<pre><span>Item A  10</span>\n<span>Item B  20</span></pre>" });
  expect(renderDocument(body)).toContain("<p>Item A  10</p><p>Item B  20</p>");
});

test("excessive nesting fails explicitly instead of expanding the subtrees", () => {
  expect(() => toMarkdown({ html: "<ul><li>".repeat(60) + "item" })).toThrow(/nesting/);
});

test("preserves long internal spacing in a preformatted message", () => {
  const row = "Item" + " ".repeat(50_000) + "10";
  expect(toMarkdown({ html: `<pre>${row}</pre>` })).toBe(row);
});

test.each(["hidden", 'style="display:none"'])(
  "a hidden message body (%s) uses plain text",
  (attribute) => {
    expect(
      toMarkdown({
        html: `<html><body ${attribute}>Preview</body></html>`,
        text: "Actual message",
      }),
    ).toBe("Actual message");
  },
);

test("an email preheader alone does not replace a plain text body", () => {
  const html = "<p><span>Pay 17</span>&nbsp;&zwnj;&nbsp;<span>200</span></p>";
  expect(renderDocument(toMarkdown({ html }))).toContain("Pay 17 200");
  expect(
    toMarkdown({
      html: '<div>&zwnj;&nbsp;</div><ol start="4"><li hidden>Preview</li></ol><span style="color:red; display: none">Hidden</span>',
      text: "Actual message",
    }),
  ).toBe("Actual message");
});

test("separates labels from values in definition lists", () => {
  const body = toMarkdown({
    html: "<dl><dt>Amount</dt><dd>$17</dd><dt>Due</dt><dd>Friday</dd></dl>",
  });
  expect(renderDocument(body)).toContain("<p>Amount</p><p>$17</p><p>Due</p><p>Friday</p>");
});

test("custom list numbers survive the viewer's automatic renumbering", () => {
  const body = toMarkdown({
    html: '<ol start="4" reversed><li>Approve</li><li value="2">Sign</li></ol>',
  });
  expect(renderDocument(body)).toContain("<p>4. Approve</p><p>2. Sign</p>");
});

test("legacy mail blocks remain separate even inside formatting wrappers", () => {
  const html =
    "<center>Invoice 17</center><center>200 due</center><b><h2>Scope</h2><ol><li>One</li><li>Two</li></ol></b>";
  const doc = renderDocument(toMarkdown({ html }));
  expect(doc).toContain("<p>Invoice 17</p><p>200 due</p><h2>Scope</h2><ol>");
  expect(doc).toContain("<li><p>Two</p></li>");
});

test("heading and image-button links retain their destinations and text without loading images", () => {
  const html =
    '<a href="/report"><h2>Report</h2></a><a href="/invoice"><img alt="View invoice" src="track.gif"></a>';
  const doc = renderDocument(toMarkdown({ html }));
  expect(doc).toMatch(/<h2><a [^>]*href="\/report">Report<\/a><\/h2>/);
  expect(doc).toContain('href="/invoice">View invoice</a>');
  expect(doc).not.toContain("track.gif");
});

test("a line break within a cell leaves neighboring empty columns in place", () => {
  const html =
    "<table><tr><th>Item</th><th>Paid</th><th>Due</th></tr><tr><td>Consulting<br>January</td><td></td><td>$500</td></tr></table>";
  const doc = renderDocument(toMarkdown({ html }));
  expect(doc).toContain("<p>Item | Paid | Due</p><p>Consulting / January |  | $500</p>");
});

test("unknown blocks separate amounts and inline markup preserves words", () => {
  const html = "<menu><li>17</li><li>200</li></menu><section>re<span>ceipt</span></section>";
  expect(renderDocument(toMarkdown({ html }))).toContain("<p>17</p><p>200</p><p>receipt</p>");
});

test("a layout table with a spacer preserves the message structure", () => {
  const html =
    '<table role="presentation"><tr><td></td><td><h2>Invoice</h2><p>Pay today</p></td></tr></table>';
  expect(renderDocument(toMarkdown({ html }))).toContain("<h2>Invoice</h2><p>Pay today</p>");
});

test("separates superseded values from their replacements", () => {
  const html =
    "<p><del>500</del><ins>300</ins></p><p><s>$50</s> $30</p><p><strike>Old</strike>New</p>";
  const doc = renderDocument(toMarkdown({ html }));
  expect(doc).toContain("(Removed: 500)  (Inserted: 300)");
  expect(doc).toContain("(Removed: $50)  $30");
  expect(doc).toContain("(Removed: Old) New");
  for (const tag of ["del", "s", "strike", "ins"]) {
    const spaced = toMarkdown({ html: `<p>Pay 17<${tag}>&nbsp;</${tag}>200</p>` });
    expect(renderDocument(spaced)).toMatch(/Pay 17\s200/);
  }
  const terms = renderDocument(
    toMarkdown({
      html: "<del><p>Old terms</p><p>$500</p></del><ins><p>New terms</p><p>$300</p></ins>",
    }),
  );
  for (const item of [
    "Removed: Old terms",
    "Removed: $500",
    "Inserted: New terms",
    "Inserted: $300",
  ])
    expect(terms).toContain(`(${item})`);
});

test("indented lines remain visible in the document viewer", () => {
  const doc = renderDocument(
    toMarkdown({ html: "<pre>Items:\n    Consulting  $500\n\tTravel  $200\nTotal $700</pre>" }),
  );
  expect(doc).toContain("Consulting  $500");
  expect(doc).toContain("Travel  $200");
  expect(doc).toContain("Total $700");
  const split = toMarkdown({ html: "<pre>Total\n<span>    $500</span></pre>" });
  expect(split).toContain("\u00a0".repeat(4) + "$500");
});

test("raised and lowered digits stay distinct from neighboring amounts", () => {
  const html = "<p>$19<sup>99</sup></p><p>10<sup>2</sup> and H<sub>2</sub>O</p>";
  expect(renderDocument(toMarkdown({ html }))).toContain("<p>$19^(99)</p><p>10^(2) and H_(2)O</p>");
  expect(renderDocument(toMarkdown({ html: "<p>19<sup> </sup>99</p>" }))).toContain("19 99");
});

test("whitespace between discarded elements cannot hide the next line", () => {
  const gap = "\n<img src=a>\n<!-- comment -->\n<img src=b>\n";
  const html = `<p>Invoice</p>${gap}<b>Amount $500</b><ul><li>Next<br>${gap}Pay today</li></ul>`;
  const doc = renderDocument(toMarkdown({ html }));
  expect(doc).toContain("<p><strong>Amount $500</strong></p>");
  expect(doc).toContain("Pay today");
});

test("hidden cells disappear while visible empty columns retain their position", () => {
  const html =
    '<table><tr><th>Item</th><th>Due</th><th>Paid</th></tr><tr><td>Work</td><td style="display:none">old</td><td>$500</td><td hidden>old</td><td></td></tr></table>';
  expect(renderDocument(toMarkdown({ html }))).toContain(
    "<p>Item | Due | Paid</p><p>Work | $500 |</p>",
  );
});

test("keeps amounts, dates, addresses and ordinary punctuation searchable in storage", () => {
  const text = "AT&T. Pay $17.50 (due 2027-01-05) to a.b@example.com - thanks!";
  expect(toMarkdown({ text })).toBe(text);
  const link = toMarkdown({ html: 'Important!<a href="/details">Read</a>' });
  expect(renderDocument(link)).toContain('href="/details">Read</a>');
  expect(toMarkdown({ html: "<p>" + text + "</p>" })).toBe(text);
});

test("quotes pipe-containing cells and preserves literal entities in links", () => {
  const html =
    '<table><tr><td>Plan A | January</td><td>$500</td></tr></table><a href="/?token=a&amp;copy;b">View</a>';
  const doc = renderDocument(toMarkdown({ html }));
  expect(doc).toContain("“Plan A | January” | $500");
  expect(doc).toContain('href="/?token=a&amp;copy;b"');
});

test("ordinary ordered starts and nested lists keep list semantics", () => {
  const doc = renderDocument(
    toMarkdown({
      html: '<ol start="1"><li>First<ul><li>Second</li></ul></li></ol><ol start="4"><li>Fourth</li></ol>',
    }),
  );
  expect(doc).toContain("<ol><li><p>First</p><ul>");
  expect(doc).toContain("<p>4. Fourth</p>");
  expect(
    renderDocument(toMarkdown({ html: "<ol reversed><li hidden>X</li><li>Y</li></ol>" })),
  ).toContain("1. Y");
});

test("removed headings and lists keep labels without Markdown markers", () => {
  const doc = renderDocument(
    toMarkdown({ html: "<del><h2>Old terms</h2><ul><li>Item</li></ul></del>" }),
  );
  expect(doc).toContain("(Removed: Old terms)");
  expect(doc).toContain("(Removed: Item)");
});
