export type SqlRelation = { schema?: string; table: string };

// Read identifiers rather than executing SQL. Ignore comments and string
// literals so they cannot introduce phantom aliases in suggestions.
export function relationForQualifier(sql: string, qualifier: string): SqlRelation | null {
  const tokens = sql.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|\[(?:\]\]|[^\]])+\]|"(?:""|[^"])+"|[A-Za-z_][\w$]*|[().,;]/g) ?? [];
  const clean = tokens.filter(token => !token.startsWith('--') && !token.startsWith('/*') && !token.startsWith("'"));
  const unquote = (value: string) => value.startsWith('[') ? value.slice(1, -1).replace(/\]\]/g, ']') : value.startsWith('"') ? value.slice(1, -1).replace(/""/g, '"') : value;
  const ident = (value?: string) => !!value && (/^[A-Za-z_][\w$]*$/.test(value) || value.startsWith('[') || value.startsWith('"'));
  const keywords = new Set(['WHERE','JOIN','INNER','LEFT','RIGHT','FULL','CROSS','ON','GROUP','ORDER','HAVING','UNION','LIMIT','OFFSET','WITH','APPLY']);
  const matches: SqlRelation[] = [];
  for (let i = 0; i < clean.length; i++) {
    if (!/^(from|join)$/i.test(clean[i]) || !ident(clean[i + 1])) continue;
    let j = i + 1;
    const parts = [unquote(clean[j++])];
    while (clean[j] === '.' && ident(clean[j + 1]) && parts.length < 3) { parts.push(unquote(clean[j + 1])); j += 2; }
    if (parts.length > 2) continue;
    if (/^as$/i.test(clean[j] ?? '')) j++;
    const next = clean[j];
    const alias = ident(next) && !keywords.has(next.toUpperCase()) ? unquote(next) : parts[parts.length - 1];
    if (alias.toLocaleLowerCase() === qualifier.toLocaleLowerCase()) matches.push({schema: parts.length === 2 ? parts[0] : undefined, table: parts[parts.length - 1]});
  }
  return matches.length === 1 ? matches[0] : null;
}

export function qualifierAtCursor(beforeCursor: string): string | null {
  const match = beforeCursor.match(/(\[(?:\]\]|[^\]])+\]|"(?:""|[^"])+"|[A-Za-z_][\w$]*)\s*\.\s*[\p{L}\p{N}_$]*$/u);
  if (!match) return null;
  const value = match[1];
  return value.startsWith('[') ? value.slice(1, -1).replace(/\]\]/g, ']') : value.startsWith('"') ? value.slice(1, -1).replace(/""/g, '"') : value;
}
