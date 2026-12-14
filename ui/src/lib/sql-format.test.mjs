import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { formatSqlText } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./sql-format.ts");

test("SQL formatting puts major clauses on their own lines and uppercases keywords", () => {
  const formatted = formatSqlText("select id,name from users where id=1 order by name desc limit 5");
  assert.match(formatted, /^SELECT id, name$/m);
  assert.match(formatted, /^FROM users$/m);
  assert.match(formatted, /^WHERE id = 1$/m);
  assert.match(formatted, /^ORDER BY name DESC$/m);
  assert.match(formatted, /^LIMIT 5$/m);
});

test("formatting leaves strings, quoted identifiers and comments alone", () => {
  const sql = `select * from "select table" where note = 'from where' -- keep me\nand x = 1 /* order by */`;
  const formatted = formatSqlText(sql);
  assert.match(formatted, /"select table"/);
  assert.match(formatted, /'from where'/);
  assert.match(formatted, /-- keep me/);
  assert.match(formatted, /\/\* order by \*\//);
});

test("formatting empty input returns empty text", () => {
  assert.equal(formatSqlText("   "), "");
});
