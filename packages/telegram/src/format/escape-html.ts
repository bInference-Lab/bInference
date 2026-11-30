/**
 * Escapes text for Telegram's HTML parse mode: `&`, `<` and `>` become entities, so any text
 * shows as itself and never as a tag. Escape every line before it joins a message.
 */
export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Escapes text for a quoted attribute of Telegram's HTML, such as a link's `href`: as
 * {@link escapeHtml}, and `"` and `'` become entities too, so a web address that holds a quote,
 * which a URL's host may, never ends the attribute.
 */
export function escapeHtmlAttribute(text: string): string {
  return escapeHtml(text).replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
