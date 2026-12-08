/**
 * The indentation a file already uses: a tab when its lines start with tabs,
 * else the narrowest leading-space run (two spaces when there is none).
 */
export function detectIndentUnit(text: string): string {
  if (/(^|\n)\t/.test(text)) return "\t";
  const widths = [...text.matchAll(/(?:^|\n)( +)\S/g)].map((match) => match[1].length);
  return " ".repeat(widths.length > 0 ? Math.max(1, Math.min(...widths)) : 2);
}
