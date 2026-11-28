// A stored source link (DOMAIN.md "Source Link") as a page gets it: the
// json_object a read selected, checked again here (https only), as
// { sourceLink } or nothing, so a row without one adds no bytes.
export function readSourceLink(value: string | null | undefined): { sourceLink?: { label: string; url: string } } {
  if (!value) return {};
  try {
    const link = JSON.parse(value) as { label?: unknown; url?: unknown };
    return typeof link.label === "string" && typeof link.url === "string" && link.url.startsWith("https://")
      ? { sourceLink: { label: link.label, url: link.url } }
      : {};
  } catch {
    return {};
  }
}

// The same subquery for a read that has the table (it is created on cold
// start, app-repository-schema.ts).
export function sourceLinkSql(kind: "entry" | "split_expense" | "trip", idExpression: string, householdExpression: string) {
  return `(SELECT json_object('label', source_links.label, 'url', source_links.url) FROM source_links WHERE source_links.household_id = ${householdExpression} AND source_links.entity_kind = '${kind}' AND source_links.entity_id = ${idExpression})`;
}
