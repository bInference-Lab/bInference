/**
 * The name a link to a page is labelled by, such as "View on bscscan.com": the page's host without
 * a leading `www.`, so every surface names one explorer the same way. Throws a `TypeError` for a
 * page that is not an absolute URL.
 */
export function explorerNameOf(page: string): string {
  return new URL(page).host.replace(/^www\./u, "");
}
