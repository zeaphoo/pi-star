//! Read-only JSON family (JSON / JSONC / JSON5) parsing and tree/table views.
//!
//! Documents are kept under an independent server-side parse limit (16 MiB,
//! depth 64, 200,000 nodes) and the tree API only returns one page of children.

use std::fs;
use std::path::Path;
use std::time::Instant;

use serde::Serialize;
use serde_json::{Map, Value};

use super::DatasetFormat;
use super::table::{self, QueryParams, TableResult};

pub const MAX_JSON_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_JSON_DEPTH: usize = 64;
pub const MAX_JSON_NODES: usize = 200_000;
pub const DEFAULT_TREE_PAGE: usize = 500;
pub const MAX_TREE_PAGE: usize = 500;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JsonNode {
    pub path: String,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<JsonNode>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<usize>,
    pub truncated: bool,
    pub has_more: bool,
}

pub fn strip_jsonc(input: &str) -> String {
    let body = input.strip_prefix('\u{feff}').unwrap_or(input);
    let mut no_comments = String::with_capacity(body.len());
    let chars: Vec<char> = body.chars().collect();
    let mut index = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    while index < chars.len() {
        let ch = chars[index];
        if in_string {
            no_comments.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            no_comments.push(ch);
            index += 1;
            continue;
        }
        if ch == '/' && index + 1 < chars.len() && chars[index + 1] == '/' {
            index += 2;
            while index < chars.len() && chars[index] != '\n' {
                index += 1;
            }
            continue;
        }
        if ch == '/' && index + 1 < chars.len() && chars[index + 1] == '*' {
            index += 2;
            while index + 1 < chars.len() && !(chars[index] == '*' && chars[index + 1] == '/') {
                if chars[index] == '\n' {
                    no_comments.push('\n');
                }
                index += 1;
            }
            if index + 1 < chars.len() {
                index += 2;
            } else {
                index = chars.len();
            }
            no_comments.push(' ');
            continue;
        }
        no_comments.push(ch);
        index += 1;
    }

    // Remove trailing commas outside strings.
    let chars: Vec<char> = no_comments.chars().collect();
    let mut out = String::with_capacity(no_comments.len());
    let mut index = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    while index < chars.len() {
        let ch = chars[index];
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            index += 1;
            continue;
        }
        if ch == ',' {
            let mut look = index + 1;
            while look < chars.len() && chars[look].is_whitespace() {
                look += 1;
            }
            if look < chars.len() && (chars[look] == '}' || chars[look] == ']') {
                index += 1;
                continue;
            }
        }
        out.push(ch);
        index += 1;
    }
    out
}

fn count_nodes(value: &Value) -> Result<(), String> {
    let mut nodes = 0usize;
    let mut stack: Vec<(&Value, usize)> = vec![(value, 1)];
    while let Some((current, depth)) = stack.pop() {
        nodes += 1;
        if nodes > MAX_JSON_NODES {
            return Err(format!(
                "JSON document exceeds the {MAX_JSON_NODES} node limit"
            ));
        }
        if depth > MAX_JSON_DEPTH {
            return Err(format!(
                "JSON document exceeds the depth limit of {MAX_JSON_DEPTH}"
            ));
        }
        match current {
            Value::Array(items) => {
                for item in items.iter().rev() {
                    stack.push((item, depth + 1));
                }
            }
            Value::Object(map) => {
                for item in map.values().rev() {
                    stack.push((item, depth + 1));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn parse_document(path: &Path, format: DatasetFormat) -> Result<Value, String> {
    if !format.is_json_document() {
        return Err(format!("{} is not a JSON document", path.display()));
    }
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_JSON_BYTES {
        return Err(format!(
            "JSON document is too large to parse (limit {} MiB)",
            MAX_JSON_BYTES / (1024 * 1024)
        ));
    }
    let text = fs::read_to_string(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::InvalidData {
            "File is not valid UTF-8 text".to_string()
        } else {
            error.to_string()
        }
    })?;
    let value = match format {
        DatasetFormat::Json => serde_json::from_str::<Value>(&text)
            .map_err(|error| format!("Invalid JSON: {error}"))?,
        DatasetFormat::Jsonc => {
            let stripped = strip_jsonc(&text);
            serde_json::from_str::<Value>(&stripped)
                .map_err(|error| format!("Invalid JSONC: {error}"))?
        }
        DatasetFormat::Json5 => {
            json5::from_str::<Value>(&text).map_err(|error| format!("Invalid JSON5: {error}"))?
        }
        _ => unreachable!(),
    };
    count_nodes(&value)?;
    Ok(value)
}

pub fn escape_pointer_token(token: &str) -> String {
    token.replace('~', "~0").replace('/', "~1")
}

fn unescape_pointer_token(token: &str) -> String {
    token.replace("~1", "/").replace("~0", "~")
}

fn child_path(parent: &str, token: &str) -> String {
    format!("{parent}/{}", escape_pointer_token(token))
}

pub fn resolve_pointer<'a>(root: &'a Value, pointer: &str) -> Result<&'a Value, String> {
    if pointer.is_empty() {
        return Ok(root);
    }
    if !pointer.starts_with('/') {
        return Err("Invalid JSON path: must be a JSON Pointer".to_string());
    }
    let mut current = root;
    for raw in pointer[1..].split('/') {
        let token = unescape_pointer_token(raw);
        match current {
            Value::Object(map) => {
                current = map
                    .get(&token)
                    .ok_or_else(|| format!("JSON path not found: {pointer}"))?;
            }
            Value::Array(items) => {
                let index: usize = token
                    .parse()
                    .map_err(|_| format!("Invalid array index in JSON path: {pointer}"))?;
                current = items
                    .get(index)
                    .ok_or_else(|| format!("JSON path not found: {pointer}"))?;
            }
            _ => return Err(format!("JSON path traverses a scalar: {pointer}")),
        }
    }
    Ok(current)
}

fn node_kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn shallow_node(path: &str, value: &Value) -> JsonNode {
    match value {
        Value::Object(map) => JsonNode {
            path: path.to_string(),
            kind: node_kind(value),
            value: None,
            children: None,
            total: Some(map.len()),
            truncated: false,
            has_more: false,
        },
        Value::Array(items) => JsonNode {
            path: path.to_string(),
            kind: node_kind(value),
            value: None,
            children: None,
            total: Some(items.len()),
            truncated: false,
            has_more: false,
        },
        other => JsonNode {
            path: path.to_string(),
            kind: node_kind(other),
            value: Some(other.clone()),
            children: None,
            total: None,
            truncated: false,
            has_more: false,
        },
    }
}

fn describe_node(path: &str, value: &Value, offset: usize, limit: usize) -> JsonNode {
    match value {
        Value::Object(map) => {
            let total = map.len();
            let children = map
                .iter()
                .skip(offset)
                .take(limit)
                .map(|(key, child)| describe_child(&child_path(path, key), child))
                .collect::<Vec<_>>();
            let has_more = offset.saturating_add(children.len()) < total;
            JsonNode {
                path: path.to_string(),
                kind: "object",
                value: None,
                children: Some(children),
                total: Some(total),
                truncated: false,
                has_more,
            }
        }
        Value::Array(items) => {
            let total = items.len();
            let children = items
                .iter()
                .enumerate()
                .skip(offset)
                .take(limit)
                .map(|(index, child)| {
                    describe_child(&child_path(path, &index.to_string()), child)
                })
                .collect::<Vec<_>>();
            let has_more = offset.saturating_add(children.len()) < total;
            JsonNode {
                path: path.to_string(),
                kind: "array",
                value: None,
                children: Some(children),
                total: Some(total),
                truncated: false,
                has_more,
            }
        }
        other => shallow_node(path, other),
    }
}

fn describe_child(path: &str, value: &Value) -> JsonNode {
    shallow_node(path, value)
}

pub fn root_node(path: &Path, format: DatasetFormat) -> Result<JsonNode, String> {
    let value = parse_document(path, format)?;
    Ok(shallow_node("", &value))
}

pub fn tree_node(
    path: &Path,
    format: DatasetFormat,
    pointer: &str,
    offset: usize,
    limit: usize,
) -> Result<JsonNode, String> {
    let limit = limit.clamp(1, MAX_TREE_PAGE);
    let document = parse_document(path, format)?;
    let value = resolve_pointer(&document, pointer)?;
    Ok(describe_node(pointer, value, offset, limit))
}

/// Materialize one bounded JSON node as a reusable table dataset.
pub fn load_table_dataset(
    path: &Path,
    format: DatasetFormat,
    pointer: &str,
) -> Result<table::TableDataset, String> {
    let document = parse_document(path, format)?;
    let value = resolve_pointer(&document, pointer)?;
    let mut columns: Vec<String> = Vec::new();
    let mut rows: Vec<Map<String, Value>>;
    let mut row_lines: Vec<usize>;
    let mut truncated = false;
    match value {
        Value::Array(items) => {
            rows = Vec::with_capacity(items.len());
            row_lines = Vec::with_capacity(items.len());
            for (index, item) in items.iter().enumerate() {
                let row = match item {
                    Value::Object(map) => map.clone(),
                    other => {
                        let mut map = Map::new();
                        map.insert("value".to_string(), other.clone());
                        map
                    }
                };
                for key in row.keys() {
                    if !columns.iter().any(|name| name == key) {
                        if columns.len() >= table::MAX_COLUMNS {
                            truncated = true;
                            continue;
                        }
                        columns.push(key.clone());
                    }
                }
                rows.push(row);
                row_lines.push(index + 1);
            }
        }
        Value::Object(map) => {
            let mut row = Map::new();
            for (key, item) in map {
                if columns.len() >= table::MAX_COLUMNS {
                    truncated = true;
                    break;
                }
                columns.push(key.clone());
                row.insert(key.clone(), item.clone());
            }
            rows = vec![row];
            row_lines = vec![1];
        }
        other => {
            let mut row = Map::new();
            row.insert("value".to_string(), other.clone());
            columns.push("value".to_string());
            rows = vec![row];
            row_lines = vec![1];
        }
    }
    for row in &mut rows {
        table::truncate_row_map(row, &mut truncated);
    }
    let column_types = table::infer_column_types(&columns, &rows);
    Ok(table::TableDataset {
        columns,
        column_types,
        rows,
        row_lines,
        errors: Vec::new(),
        truncated,
    })
}

pub fn table_at(
    path: &Path,
    format: DatasetFormat,
    pointer: &str,
    params: QueryParams,
) -> Result<TableResult, String> {
    let started = Instant::now();
    let document = parse_document(path, format)?;
    let value = resolve_pointer(&document, pointer)?;
    let mut columns: Vec<String> = Vec::new();
    let mut rows: Vec<Map<String, Value>>;
    let mut row_lines: Vec<usize>;
    let mut columns_truncated = false;
    match value {
        Value::Array(items) => {
            rows = Vec::with_capacity(items.len());
            row_lines = Vec::with_capacity(items.len());
            for (index, item) in items.iter().enumerate() {
                let row = match item {
                    Value::Object(map) => map.clone(),
                    other => {
                        let mut map = Map::new();
                        map.insert("value".to_string(), other.clone());
                        map
                    }
                };
                for key in row.keys() {
                    if !columns.iter().any(|name| name == key) {
                        if columns.len() >= table::MAX_COLUMNS {
                            columns_truncated = true;
                            continue;
                        }
                        columns.push(key.clone());
                    }
                }
                rows.push(row);
                row_lines.push(index + 1);
            }
        }
        Value::Object(map) => {
            // A single object is one row, with each key as a column.
            let mut row = Map::new();
            for (key, item) in map {
                if columns.len() >= table::MAX_COLUMNS {
                    columns_truncated = true;
                    break;
                }
                columns.push(key.clone());
                row.insert(key.clone(), item.clone());
            }
            rows = vec![row];
            row_lines = vec![1];
        }
        other => {
            // A scalar has no keys: show it as the sole cell of a one-column row.
            let mut row = Map::new();
            row.insert("value".to_string(), other.clone());
            columns.push("value".to_string());
            rows = vec![row];
            row_lines = vec![1];
        }
    }
    let mut result = table::query_value_rows(columns, rows, row_lines, params, started)?;
    if columns_truncated {
        result.truncated = true;
        result.has_more = true;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn temp_file(name: &str, body: &str) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        fs::write(&path, body).unwrap();
        (dir, path)
    }

    #[test]
    fn parses_jsonc_comments_and_trailing_commas() {
        let (_dir, path) = temp_file(
            "config.jsonc",
            "{\n  // comment\n  \"name\": \"demo\",\n  \"items\": [1, 2,],\n}\n",
        );
        let value = parse_document(&path, DatasetFormat::Jsonc).unwrap();
        assert_eq!(value["name"], json!("demo"));
        assert_eq!(value["items"], json!([1, 2]));
    }

    #[test]
    fn parses_json5_extensions() {
        let (_dir, path) = temp_file(
            "config.json5",
            "{ // comment\n  unquoted: 'single',\n  hexadecimal: 0x10,\n  trailing: [1, 2,],\n}\n",
        );
        let value = parse_document(&path, DatasetFormat::Json5).unwrap();
        assert_eq!(value["unquoted"], json!("single"));
        assert_eq!(value["hexadecimal"], json!(16));
        assert_eq!(value["trailing"], json!([1, 2]));
    }

    #[test]
    fn malformed_json_reports_position() {
        let (_dir, path) = temp_file("bad.json5", "{\n  broken:\n}\n");
        let error = parse_document(&path, DatasetFormat::Json5).unwrap_err();
        assert!(error.contains("Invalid JSON5"));
    }

    #[test]
    fn tree_pages_children_and_decodes_json_pointer() {
        let (_dir, path) = temp_file("doc.json", "{\"a/b\": [1, 2, 3], \"~key\": {\"x\": true}}");
        let root = tree_node(&path, DatasetFormat::Json, "", 0, 1).unwrap();
        assert_eq!(root.kind, "object");
        assert_eq!(root.children.as_ref().unwrap().len(), 1);
        assert_eq!(root.total, Some(2));
        assert!(root.has_more);
        let next = tree_node(&path, DatasetFormat::Json, "", 1, 1).unwrap();
        assert_eq!(next.children.as_ref().unwrap().len(), 1);
        assert!(!next.has_more);
        let escaped = child_path("", "a/b");
        let array = tree_node(&path, DatasetFormat::Json, &escaped, 0, 2).unwrap();
        assert_eq!(array.kind, "array");
        assert_eq!(array.children.as_ref().unwrap().len(), 2);
        assert_eq!(array.total, Some(3));
        assert!(array.has_more);
        let second = tree_node(&path, DatasetFormat::Json, &format!("{escaped}/1"), 0, 10).unwrap();
        assert_eq!(second.value, Some(json!(2)));
    }

    #[test]
    fn table_view_reads_object_array_with_pagination_and_filter() {
        let (_dir, path) = temp_file(
            "items.json",
            "[{\"id\":1,\"name\":\"a\"},{\"id\":2,\"name\":\"b\"},{\"id\":3,\"name\":\"c\"}]",
        );
        let result = table_at(
            &path,
            DatasetFormat::Json,
            "",
            QueryParams {
                limit: 2,
                offset: 0,
                sort: Some("id".to_string()),
                desc: true,
                filters: vec![table::QueryFilter {
                    column: "id".to_string(),
                    op: "gte".to_string(),
                    value: Some("2".to_string()),
                }],
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.rows[0]["id"], json!(3));
        assert_eq!(result.rows[1]["id"], json!(2));
        assert!(!result.has_more);
        assert_eq!(result.total, Some(2));
    }

    #[test]
    fn object_and_scalar_roots_are_single_row_tables() {
        let (_dir, path) = temp_file("obj.json", "{\"a\":1,\"b\":[2,3]}");
        let result = table_at(&path, DatasetFormat::Json, "", QueryParams::default()).unwrap();
        assert_eq!(result.columns.len(), 2);
        assert_eq!(result.columns[0].name, "a");
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0]["a"], json!(1));
        assert_eq!(result.rows[0]["b"], json!([2, 3]));
        assert_eq!(result.total, Some(1));

        let (_dir2, scalar) = temp_file("scalar.json", "42");
        let result = table_at(&scalar, DatasetFormat::Json, "", QueryParams::default()).unwrap();
        assert_eq!(result.columns.len(), 1);
        assert_eq!(result.columns[0].name, "value");
        assert_eq!(result.rows[0]["value"], json!(42));
    }

    #[test]
    fn rejects_too_deep_documents() {

        let mut deep = String::new();
        for _ in 0..70 {
            deep.push_str("{\"a\":");
        }
        deep.push('1');
        for _ in 0..70 {
            deep.push('}');
        }
        let (_dir2, path2) = temp_file("deep.json", &deep);
        let error = parse_document(&path2, DatasetFormat::Json).unwrap_err();
        assert!(error.contains("depth limit"));
    }
}
