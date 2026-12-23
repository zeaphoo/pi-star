# Test data files

Generated fixtures for exercising the data viewer (table, continuous scrolling,
filtering, sorting, JSON tree/column/table/source views and caches):

- `orders.csv` — 200 rows, quoted commas/newlines, Chinese text, empty notes and mixed types.
- `orders-large.csv` — 5,000 rows, useful for scrolling beyond the initial 200-row window.
- `wide.csv` — 80 columns × 200 rows, useful for horizontal scrolling/column menus.
- `metrics.tsv` — 1,000 rows, tab-separated metrics.
- `events.jsonl` — 3,000 valid JSONL rows with nested objects/arrays and null fields.
- `events-malformed.jsonl` — 200 lines with 5 malformed lines for error display.
- `catalog.json` — 1,200-element JSON array for JSON tree/column/table views.
- `config.json5` — small nested JSON5 document with comments/trailing commas.
