/** A header-only CSV as a data link, so the download needs no request and no cleanup. */
export function templateHref(columns: readonly string[]): string {
  return `data:text/csv;charset=utf-8,${encodeURIComponent(columns.join(',') + '\n')}`;
}
