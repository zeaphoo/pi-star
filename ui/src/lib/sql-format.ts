// A deliberately small SQL formatter for the Query page: it makes the common
// clauses readable without pretending to be a parser. Strings, quoted
// identifiers and comments are copied verbatim.

const KEYWORDS = new Set([
  "SELECT", "DISTINCT", "FROM", "WHERE", "GROUP", "BY", "ORDER", "HAVING",
  "LIMIT", "OFFSET", "UNION", "ALL", "EXCEPT", "INTERSECT", "JOIN", "LEFT",
  "RIGHT", "INNER", "OUTER", "CROSS", "ON", "USING", "AS", "AND", "OR", "NOT",
  "IN", "IS", "NULL", "LIKE", "BETWEEN", "CASE", "WHEN", "THEN", "ELSE", "END",
  "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE",
  "VIEW", "INDEX", "TRIGGER", "DROP", "ALTER", "WITH", "EXISTS", "ASC", "DESC",
  "EXPLAIN", "QUERY", "PLAN", "PRIMARY", "KEY", "REFERENCES", "DEFAULT",
  "UNIQUE", "CHECK", "PRAGMA",
]);

const NEWLINE_BEFORE = new Set([
  "SELECT", "FROM", "WHERE", "GROUP", "ORDER", "HAVING", "LIMIT", "OFFSET",
  "UNION", "EXCEPT", "INTERSECT", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER",
  "CROSS", "VALUES", "SET", "RETURNING",
]);

type Token = { kind: "word" | "string" | "comment" | "punct" | "space"; text: string };

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (/\s/.test(char)) {
      while (index < sql.length && /\s/.test(sql[index])) index += 1;
      tokens.push({ kind: "space", text: " " });
      continue;
    }
    if (char === "-" && sql[index + 1] === "-") {
      const end = sql.indexOf("\n", index);
      const stop = end === -1 ? sql.length : end;
      tokens.push({ kind: "comment", text: sql.slice(index, stop) });
      index = stop;
      continue;
    }
    if (char === "/" && sql[index + 1] === "*") {
      const end = sql.indexOf("*/", index + 2);
      const stop = end === -1 ? sql.length : end + 2;
      tokens.push({ kind: "comment", text: sql.slice(index, stop) });
      index = stop;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      let stop = index + 1;
      while (stop < sql.length) {
        if (sql[stop] === quote) {
          if (sql[stop + 1] === quote) {
            stop += 2;
            continue;
          }
          stop += 1;
          break;
        }
        stop += 1;
      }
      tokens.push({ kind: "string", text: sql.slice(index, stop) });
      index = stop;
      continue;
    }
    if (char === "[") {
      const end = sql.indexOf("]", index + 1);
      const stop = end === -1 ? sql.length : end + 1;
      tokens.push({ kind: "string", text: sql.slice(index, stop) });
      index = stop;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let stop = index + 1;
      while (stop < sql.length && /[A-Za-z0-9_$]/.test(sql[stop])) stop += 1;
      tokens.push({ kind: "word", text: sql.slice(index, stop) });
      index = stop;
      continue;
    }
    if (/[0-9]/.test(char)) {
      let stop = index + 1;
      while (stop < sql.length && /[0-9.]/.test(sql[stop])) stop += 1;
      if (stop < sql.length && /[eE]/.test(sql[stop])) {
        stop += 1;
        if (stop < sql.length && /[+-]/.test(sql[stop])) stop += 1;
        while (stop < sql.length && /[0-9]/.test(sql[stop])) stop += 1;
      }
      tokens.push({ kind: "word", text: sql.slice(index, stop) });
      index = stop;
      continue;
    }
    tokens.push({ kind: "punct", text: char });
    index += 1;
  }
  return tokens;
}

export function formatSqlText(sql: string): string {
  const tokens = tokenize(sql);
  let out = "";
  const pushNewline = () => {
    out = out.replace(/[ \t]+$/g, "");
    if (out && !out.endsWith("\n")) out += "\n";
  };
  const lastNonSpace = () => out.trimEnd().split(/\s+/).at(-1)?.toUpperCase() ?? "";
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === "space") {
      if (out && !out.endsWith(" ") && !out.endsWith("\n") && !out.endsWith("(")) out += " ";
      continue;
    }
    if (token.kind === "comment") {
      pushNewline();
      out += token.text;
      pushNewline();
      continue;
    }
    if (token.kind === "word") {
      const upper = token.text.toUpperCase();
      if (upper === "BY" && ["GROUP", "ORDER"].includes(lastNonSpace())) {
        if (out && !out.endsWith(" ") && !out.endsWith("\n")) out += " ";
        out += upper;
        continue;
      }
      if (KEYWORDS.has(upper)) {
        if (NEWLINE_BEFORE.has(upper) && out.trim() && !/[(,]\s*$/.test(out)) {
          pushNewline();
        } else if (NEWLINE_BEFORE.has(lastNonSpace()) && !out.endsWith("\n")) {
          pushNewline();
        }
        out = out.replace(/[ \t]+$/g, "");
        if (out && !out.endsWith("\n") && !out.endsWith("(") && !out.endsWith(" ")) out += " ";
        out += upper;
      } else {
        if (out && !out.endsWith(" ") && !out.endsWith("\n") && !out.endsWith("(")) out += " ";
        out += token.text;
      }
      continue;
    }
    if (token.text === ",") {
      out = out.trimEnd();
      out += ", ";
      continue;
    }
    if (token.text === "(") {
      out = out.trimEnd();
      out += "(";
      continue;
    }
    if (token.text === ")") {
      out = out.trimEnd();
      out += ")";
      continue;
    }
    if (token.text === ".") {
      out = out.trimEnd();
      out += ".";
      continue;
    }
    if (token.text === ";") {
      out = out.trimEnd();
      out += ";\n";
      continue;
    }
    if ("=<>+-*/".includes(token.text)) {
      out = out.trimEnd();
      out += ` ${token.text} `;
      continue;
    }
    out += token.text;
  }
  return out.trim();
}
