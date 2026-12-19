// The canvas in a chat keeps the design system's own palette: the host's
// colours, radii and shadows never replace our tokens, so the frame looks the
// same as the web canvas whatever the host page around it. The host's color
// scheme (light or dark) and fonts apply, so the frame matches a dark host
// using our dark token set (`data-theme="dark"` and `color-scheme: dark`).
import { applyHostFonts, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";

/** The host style variables the frame takes: its font stacks, which share our token names. */
const hostFontVariables = ["--font-sans", "--font-mono"] as const;

/** Applies one host context (or its partial change delta) to the document. */
export function applyHostTheme(
  context: Pick<McpUiHostContext, "theme" | "styles">,
  root: HTMLElement = document.documentElement,
): void {
  if (context.theme !== undefined) {
    const theme = context.theme === "dark" ? "dark" : "light";
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  } else if (!root.dataset.theme) {
    root.dataset.theme = "light";
    root.style.colorScheme = "light";
  }
  const variables = context.styles?.variables as Record<string, string | undefined> | undefined;
  if (variables)
    for (const name of hostFontVariables) {
      const value = variables[name];
      if (typeof value === "string" && value.trim() !== "") {
        root.style.setProperty(name, value);
        if (name === "--font-sans") root.style.setProperty("--font-ui", value);
        if (name === "--font-mono") root.style.setProperty("--font-ui-mono", value);
      }
    }
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}
