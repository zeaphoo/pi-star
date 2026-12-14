//! Read-only SQLite browsing for the preview workspace.
//!
//! A project's SQLite file is the other half of "look at what the app did": the page
//! shows the UI, the table shows the row it just wrote. This module opens a
//! project's `.db`/`.sqlite` file **read-only at three levels** — the connection
//! flag, `PRAGMA query_only`, and a statement gate that refuses anything but a
//! single read before it is prepared — and it never writes, vacuums, attaches or
//! changes a journal mode.
//!
//! Everything here is synchronous SQLite work; the routes put it on the blocking
//! pool (`crate::routes::blocking`), and a query that runs longer than
//! `QUERY_TIMEOUT` is interrupted instead of pinning a worker.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Result, anyhow, bail};
use parking_lot::Mutex;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Rows one result may return; the route clamps the caller's `limit` to this.
pub const MAX_ROWS: usize = 500;
/// One cell longer than this is cut and the result says so.
pub const MAX_CELL_BYTES: usize = 64 * 1024;
/// The cell inspector fetches up to this much; larger values say they were cut.
pub const MAX_CELL_FETCH_BYTES: usize = 2 * 1024 * 1024;
/// The whole serialized result stays under this, however many small rows it is.
pub const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
pub const QUERY_TIMEOUT: Duration = Duration::from_secs(10);

const MAX_FILES: usize = 200;
const SCAN_DEPTH: usize = 4;
/// Directories that hold dependencies and build output, never a dev SQLite file.
const SKIPPED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "venv",
    ".venv",
    "__pycache__",
    "pods",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".gradle",
    ".git",
    ".fodelta",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteFile {
    /// Relative to the project root, with `/` separators.
    pub path: String,
    pub size: u64,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteConnection {
    pub id: String,
    pub cwd: String,
    pub path: String,
    pub label: String,
    pub tables: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteFileStat {
    pub size: u64,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteCellValue {
    pub kind: &'static str,
    pub text: Option<String>,
    pub base64: Option<String>,
    pub hex: Option<String>,
    pub mime: Option<String>,
    pub size: Option<usize>,
    pub truncated: bool,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct SqliteFilter {
    pub column: String,
    pub op: String,
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteColumn {
    pub name: String,
    #[serde(rename = "type")]
    pub declared_type: String,
    pub not_null: bool,
    pub primary_key: bool,
    #[serde(rename = "default")]
    pub default_value: Option<String>,
    /// "VIRTUAL" or "STORED" for a generated column.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generated: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteIndex {
    pub name: String,
    pub unique: bool,
    pub origin: String,
    pub columns: Vec<String>,
    pub sql: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteForeignKey {
    pub table: String,
    pub from: String,
    pub to: Option<String>,
    pub on_update: String,
    pub on_delete: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteTrigger {
    pub name: String,
    pub sql: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteObject {
    pub name: String,
    pub kind: &'static str,
    /// The CREATE TABLE / CREATE VIEW statement from sqlite_master.
    pub sql: Option<String>,
    pub columns: Vec<SqliteColumn>,
    pub indexes: Vec<SqliteIndex>,
    pub foreign_keys: Vec<SqliteForeignKey>,
    pub triggers: Vec<SqliteTrigger>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteSchema {
    pub objects: Vec<SqliteObject>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteResult {
    pub columns: Vec<String>,
    pub rows: Vec<Value>,
    pub truncated: bool,
    pub ms: u64,
    /// Only a table page counts its whole result; an arbitrary query does not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    /// Row identities for the table page's rows when the table has rowids.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_ids: Option<Vec<Value>>,
    /// A write statement's affected-row count.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changes: Option<u64>,
}

/// The connections this process has opened. IDs are stable per file, so two
/// tabs (or two windows) looking at one SQLite file share the entry.
pub struct SqliteRegistry {
    connections: Mutex<HashMap<String, SqliteConnection>>,
}

impl Default for SqliteRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl SqliteRegistry {
    pub fn new() -> Self {
        Self {
            connections: Mutex::new(HashMap::new()),
        }
    }

    /// Register a SQLite file: resolve it, prove it is one, count its tables.
    pub fn open(&self, cwd: &Path, requested: &Path) -> Result<SqliteConnection> {
        let path = resolve_sqlite_path(cwd, requested)?;
        let id = connection_id(&path);
        if let Some(existing) = self.connections.lock().get(&id) {
            return Ok(existing.clone());
        }
        let (connection, _) = open_read_only(&path)?;
        let tables = count_tables(&connection)?;
        let info = SqliteConnection {
            id,
            cwd: cwd.to_string_lossy().to_string(),
            label: path
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| path.to_string_lossy().to_string()),
            path: path.to_string_lossy().to_string(),
            tables,
        };
        self.connections
            .lock()
            .insert(info.id.clone(), info.clone());
        Ok(info)
    }

    pub fn get(&self, id: &str) -> Option<SqliteConnection> {
        self.connections.lock().get(id).cloned()
    }

    pub fn remove(&self, id: &str) -> bool {
        self.connections.lock().remove(id).is_some()
    }
}

/// The SQLite file a request names, relative to the project or absolute.
pub fn resolve_sqlite_path(cwd: &Path, requested: &Path) -> Result<PathBuf> {
    let joined = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        cwd.join(requested)
    };
    let path = std::fs::canonicalize(&joined)
        .map_err(|_| anyhow!("SQLite file not found: {}", joined.display()))?;
    if !path.is_file() {
        bail!("Not a file: {}", path.display());
    }
    Ok(path)
}

fn connection_id(path: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    hex::encode(&hasher.finalize()[..8])
}

pub fn file_stat(path: &Path) -> Result<SqliteFileStat> {
    let metadata = std::fs::metadata(path)
        .map_err(|error| anyhow!("Could not read {}: {error}", path.display()))?;
    Ok(SqliteFileStat {
        size: metadata.len(),
        modified_at: metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or_default(),
    })
}

/// Open the file read-only and pin the connection there: the flag stops SQLite
/// from writing at all, and `query_only` is a second wall for a path that would
/// bypass the flag.
fn open_connection(path: &Path, writable: bool) -> Result<(Connection, rusqlite::InterruptHandle)> {
    let flags = if writable {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let connection = Connection::open_with_flags(path, flags)
        .map_err(|error| anyhow!("Could not open {}: {error}", path.display()))?;
    connection.busy_timeout(Duration::from_millis(2000))?;
    if !writable {
        connection.execute_batch("PRAGMA query_only = ON;")?;
    }
    let handle = connection.get_interrupt_handle();
    Ok((connection, handle))
}

fn open_read_only(path: &Path) -> Result<(Connection, rusqlite::InterruptHandle)> {
    open_connection(path, false)
}

fn open_read_write(path: &Path) -> Result<(Connection, rusqlite::InterruptHandle)> {
    open_connection(path, true)
}

fn count_tables(connection: &Connection) -> Result<usize> {
    let count: i64 = connection.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        [],
        |row| row.get(0),
    )?;
    Ok(count as usize)
}

// ── Discovery ───────────────────────────────────────────────────────────────

/// The SQLite files a project already has, relative to its root.
pub fn discover(root: &Path) -> Vec<SqliteFile> {
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out.truncate(MAX_FILES);
    out
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<SqliteFile>) {
    if depth > SCAN_DEPTH || out.len() >= MAX_FILES {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.is_dir() {
            if !SKIPPED_DIRS.contains(&name) {
                walk(root, &path, depth + 1, out);
            }
            continue;
        }
        if !metadata.is_file() || !is_sqlite_file(name) {
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        out.push(SqliteFile {
            path: relative,
            size: metadata.len(),
            modified_at: metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as i64)
                .unwrap_or_default(),
        });
    }
}

fn is_sqlite_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".db", ".sqlite", ".sqlite3", ".db3"]
        .iter()
        .any(|extension| lower.ends_with(extension))
}

// ── Schema ──────────────────────────────────────────────────────────────────

pub fn read_schema(path: &Path) -> Result<SqliteSchema> {
    let (connection, _) = open_read_only(path)?;
    let entries = connection
        .prepare(
            "SELECT name, type, sql, tbl_name FROM sqlite_master \
             WHERE type IN ('table', 'view', 'trigger') AND name NOT LIKE 'sqlite_%' \
             ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 ELSE 2 END, name",
        )?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut objects = Vec::new();
    let mut triggers: HashMap<String, Vec<SqliteTrigger>> = HashMap::new();
    for (name, kind, sql, table_name) in entries {
        if kind == "trigger" {
            triggers
                .entry(table_name)
                .or_default()
                .push(SqliteTrigger { name, sql });
        } else {
            objects.push((name, kind, sql));
        }
    }
    let mut out = Vec::with_capacity(objects.len());
    for (name, kind, sql) in objects {
        out.push(SqliteObject {
            columns: table_columns(&connection, &name)?,
            indexes: table_indexes(&connection, &name)?,
            foreign_keys: table_foreign_keys(&connection, &name)?,
            triggers: triggers.remove(&name).unwrap_or_default(),
            kind: if kind == "view" { "view" } else { "table" },
            sql,
            name,
        });
    }
    Ok(SqliteSchema { objects: out })
}

fn table_columns(connection: &Connection, table: &str) -> Result<Vec<SqliteColumn>> {
    let mut statement = connection.prepare(
        "SELECT name, type, \"notnull\", dflt_value, pk, hidden FROM pragma_table_xinfo(?1)",
    )?;
    let columns = statement
        .query_map([table], |row| {
            let hidden: i64 = row.get(5)?;
            Ok((
                SqliteColumn {
                    name: row.get(0)?,
                    declared_type: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    not_null: row.get::<_, i64>(2)? != 0,
                    default_value: row.get(3)?,
                    primary_key: row.get::<_, i64>(4)? != 0,
                    generated: match hidden {
                        2 => Some("VIRTUAL".into()),
                        3 => Some("STORED".into()),
                        _ => None,
                    },
                },
                hidden,
            ))
        })?
        .filter_map(|row| row.ok())
        .filter(|(_, hidden)| *hidden != 1)
        .map(|(column, _)| column)
        .collect::<Vec<_>>();
    Ok(columns)
}

fn table_indexes(connection: &Connection, table: &str) -> Result<Vec<SqliteIndex>> {
    let mut statement =
        connection.prepare("SELECT name, \"unique\", origin FROM pragma_index_list(?1)")?;
    let indexes = statement
        .query_map([table], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)? != 0,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::with_capacity(indexes.len());
    for (name, unique, origin) in indexes {
        let columns = connection
            .prepare("SELECT name FROM pragma_index_info(?1)")?
            .query_map([&name], |row| row.get::<_, Option<String>>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect();
        let sql: Option<String> = connection
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [&name],
                |row| row.get(0),
            )
            .ok()
            .flatten();
        out.push(SqliteIndex {
            name,
            unique,
            origin,
            columns,
            sql,
        });
    }
    Ok(out)
}

fn table_foreign_keys(connection: &Connection, table: &str) -> Result<Vec<SqliteForeignKey>> {
    let mut statement = connection.prepare(
        "SELECT \"table\", \"from\", \"to\", on_update, on_delete FROM pragma_foreign_key_list(?1)",
    )?;
    let keys = statement
        .query_map([table], |row| {
            Ok(SqliteForeignKey {
                table: row.get(0)?,
                from: row.get(1)?,
                to: row.get(2)?,
                on_update: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                on_delete: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(keys)
}

// ── Statements ──────────────────────────────────────────────────────────────

/// What a read-only preview may run, checked on the text before it is prepared.
///
/// The connection is the real guarantee; this is the answer the user gets before
/// a write ever reaches SQLite, and it keeps a typo from becoming an error that
/// looks like a crash.
pub fn check_statement(sql: &str) -> Result<()> {
    let cleaned = strip_literals_and_comments(sql);
    let statement = cleaned.trim().trim_end_matches(';').trim();
    if statement.is_empty() {
        bail!("Enter a statement");
    }
    if statement.contains(';') {
        bail!("Run one statement at a time");
    }
    let lower = statement.to_ascii_lowercase();
    let first = first_word(&lower).unwrap_or_default();
    match first.as_str() {
        "select" | "values" | "table" => Ok(()),
        "with" => {
            if !contains_word(&lower, "select") && !contains_word(&lower, "values") {
                bail!("Only read-only statements can run here");
            }
            if WRITE_WORDS.iter().any(|word| contains_word(&lower, word)) {
                bail!("Only read-only statements can run here");
            }
            Ok(())
        }
        "explain" => {
            if ["select", "values", "with"]
                .iter()
                .any(|word| contains_word(&lower, word))
                || contains_word(&lower, "query")
            {
                Ok(())
            } else {
                bail!("Only read-only statements can run here");
            }
        }
        "pragma" => {
            let name = first_word(lower["pragma".len()..].trim_start()).unwrap_or_default();
            if lower.contains('=') {
                bail!("Changing a pragma is a write; this preview is read-only");
            }
            if !READ_PRAGMAS.contains(&name.as_str()) {
                bail!("This pragma is not available in the read-only preview");
            }
            Ok(())
        }
        _ => bail!("Only read-only statements can run here"),
    }
}

fn check_one_statement(sql: &str) -> Result<()> {
    let cleaned = strip_literals_and_comments(sql);
    let statement = cleaned.trim().trim_end_matches(';').trim();
    if statement.is_empty() {
        bail!("Enter a statement");
    }
    if statement.contains(';') {
        bail!("Run one statement at a time");
    }
    Ok(())
}

const WRITE_WORDS: &[&str] = &[
    "insert",
    "update",
    "delete",
    "replace",
    "attach",
    "detach",
    "create",
    "drop",
    "alter",
    "vacuum",
    "reindex",
    "analyze",
    "begin",
    "commit",
    "rollback",
    "savepoint",
];

/// Pragmas that only read.
const READ_PRAGMAS: &[&str] = &[
    "table_info",
    "table_xinfo",
    "table_list",
    "index_list",
    "index_info",
    "index_xinfo",
    "foreign_key_list",
    "foreign_key_check",
    "database_list",
    "collation_list",
    "function_list",
    "module_list",
    "pragma_list",
    "page_count",
    "page_size",
    "encoding",
    "user_version",
    "schema_version",
    "data_version",
    "application_id",
    "freelist_count",
    "integrity_check",
    "quick_check",
    "compile_options",
];

fn first_word(value: &str) -> Option<String> {
    let start = value.find(|c: char| c.is_ascii_alphabetic())?;
    let rest = &value[start..];
    let end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

fn contains_word(haystack: &str, needle: &str) -> bool {
    haystack.match_indices(needle).any(|(index, _)| {
        let before = haystack[..index].chars().next_back();
        let after = haystack[index + needle.len()..].chars().next();
        !before.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
            && !after.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// Comments and literals become spaces, so a keyword in a string is not a verb.
fn strip_literals_and_comments(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut index = 0;
    while index < bytes.len() {
        let current = bytes[index];
        match current {
            b'-' if bytes.get(index + 1) == Some(&b'-') => {
                while index < bytes.len() && bytes[index] != b'\n' {
                    index += 1;
                }
                out.push(' ');
            }
            b'/' if bytes.get(index + 1) == Some(&b'*') => {
                index += 2;
                while index < bytes.len()
                    && !(bytes[index] == b'*' && bytes.get(index + 1) == Some(&b'/'))
                {
                    index += 1;
                }
                index = (index + 2).min(bytes.len());
                out.push(' ');
            }
            b'\'' | b'"' | b'`' => {
                let quote = current;
                index += 1;
                while index < bytes.len() {
                    if bytes[index] == quote {
                        if bytes.get(index + 1) == Some(&quote) {
                            index += 2;
                            continue;
                        }
                        index += 1;
                        break;
                    }
                    index += 1;
                }
                out.push(' ');
            }
            b'[' => {
                while index < bytes.len() && bytes[index] != b']' {
                    index += 1;
                }
                index = (index + 1).min(bytes.len());
                out.push(' ');
            }
            _ => {
                // Copy the character, not the byte, so multi-byte text survives.
                let character = sql[index..].chars().next().unwrap_or(' ');
                out.push(character);
                index += character.len_utf8();
            }
        }
    }
    out
}

/// `"name"` with an embedded quote doubled; a table name is never interpolated
/// raw into SQL.
pub fn quote_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

// ── Rows and queries ────────────────────────────────────────────────────────

/// A table's page. The table and order are validated against the schema before
/// the generated SQL is built; the limit and offset are numbers.
#[allow(dead_code)]
pub fn build_rows_sql(
    table: &str,
    limit: usize,
    offset: usize,
    order: Option<&str>,
    descending: bool,
) -> String {
    build_rows_sql_where(table, limit, offset, order, descending, None)
}

fn build_rows_sql_where(
    table: &str,
    limit: usize,
    offset: usize,
    order: Option<&str>,
    descending: bool,
    where_clause: Option<&str>,
) -> String {
    build_rows_sql_full(table, limit, offset, order, descending, where_clause, false)
}

fn build_rows_sql_full(
    table: &str,
    limit: usize,
    offset: usize,
    order: Option<&str>,
    descending: bool,
    where_clause: Option<&str>,
    include_rowid: bool,
) -> String {
    let mut sql = if include_rowid {
        format!(
            "SELECT rowid AS \"__pi_star_rowid\", * FROM {}",
            quote_identifier(table)
        )
    } else {
        format!("SELECT * FROM {}", quote_identifier(table))
    };
    if let Some(clause) = where_clause {
        sql.push_str(&format!(" WHERE {clause}"));
    }
    if let Some(order) = order {
        sql.push_str(&format!(
            " ORDER BY {} {}",
            quote_identifier(order),
            if descending { "DESC" } else { "ASC" }
        ));
    }
    sql.push_str(&format!(" LIMIT {limit} OFFSET {offset}"));
    sql
}

fn sql_string_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn escape_like_pattern(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        if matches!(character, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}

/// A search matches the text of any column. LIKE wildcards in the needle are
/// escaped, so a user searching for `100%` finds that text rather than everything.
pub fn search_where(columns: &[String], search: &str) -> Option<String> {
    let search = search.trim();
    if search.is_empty() || columns.is_empty() {
        return None;
    }
    let literal = sql_string_literal(&format!("%{}%", escape_like_pattern(search)));
    let conditions: Vec<String> = columns
        .iter()
        .map(|column| {
            format!(
                "CAST({} AS TEXT) LIKE {literal} ESCAPE '\\'",
                quote_identifier(column)
            )
        })
        .collect();
    Some(format!("({})", conditions.join(" OR ")))
}

/// Validate and render per-column filters. Every column must exist in the
/// table, and operators are an explicit allowlist so no SQL is interpolated
/// from the request.
pub fn filters_where(columns: &[String], filters: &[SqliteFilter]) -> Result<Option<String>> {
    if filters.is_empty() {
        return Ok(None);
    }
    let mut conditions = Vec::with_capacity(filters.len());
    for filter in filters {
        if !columns.iter().any(|column| column == &filter.column) {
            bail!("Unknown column: {}", filter.column);
        }
        let column = quote_identifier(&filter.column);
        let value = filter.value.as_deref().unwrap_or("");
        let like = |pattern: String| {
            format!(
                "CAST({column} AS TEXT) LIKE {} ESCAPE '\\'",
                sql_string_literal(&pattern)
            )
        };
        let condition = match filter.op.as_str() {
            "contains" => like(format!("%{}%", escape_like_pattern(value))),
            "startsWith" => like(format!("{}%", escape_like_pattern(value))),
            "endsWith" => like(format!("%{}", escape_like_pattern(value))),
            "equals" => format!("CAST({column} AS TEXT) = {}", sql_string_literal(value)),
            "notEquals" => format!("CAST({column} AS TEXT) != {}", sql_string_literal(value)),
            "gt" | "gte" | "lt" | "lte" => {
                let comparison = match filter.op.as_str() {
                    "gt" => ">",
                    "gte" => ">=",
                    "lt" => "<",
                    _ => "<=",
                };
                match value.trim().parse::<f64>() {
                    Ok(number) if number.is_finite() => format!("{column} {comparison} {number}"),
                    _ => format!(
                        "CAST({column} AS TEXT) {comparison} {}",
                        sql_string_literal(value)
                    ),
                }
            }
            "isNull" => format!("{column} IS NULL"),
            "isNotNull" => format!("{column} IS NOT NULL"),
            other => bail!("Unknown filter operator: {other}"),
        };
        conditions.push(condition);
    }
    Ok(Some(format!("({})", conditions.join(" AND "))))
}

fn combine_where(first: Option<String>, second: Option<String>) -> Option<String> {
    match (first, second) {
        (Some(first), Some(second)) => Some(format!("({first} AND {second})")),
        (Some(only), None) | (None, Some(only)) => Some(only),
        (None, None) => None,
    }
}

/// The column names of a table or view, or an error when it does not exist.
pub fn table_column_names(connection: &Connection, table: &str) -> Result<Vec<String>> {
    let exists: i64 = connection.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?1",
        [table],
        |row| row.get(0),
    )?;
    if exists == 0 {
        bail!("Unknown table: {table}");
    }
    let mut statement = connection.prepare("SELECT name FROM pragma_table_info(?1)")?;
    let names = statement
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(names)
}

#[allow(dead_code)]
pub fn run_query(connection: &Connection, sql: &str, limit: usize) -> Result<SqliteResult> {
    run_statement(connection, sql, limit, false)
}

pub fn run_statement(
    connection: &Connection,
    sql: &str,
    limit: usize,
    allow_write: bool,
) -> Result<SqliteResult> {
    let mut statement = connection
        .prepare(sql)
        .map_err(|error| anyhow!("{error}"))?;
    // The authoritative check: SQLite itself says whether this reads or writes.
    if !statement.readonly() {
        if !allow_write {
            bail!("Only read-only statements can run here");
        }
        let changes = statement.execute([])? as u64;
        return Ok(SqliteResult {
            columns: Vec::new(),
            rows: Vec::new(),
            truncated: false,
            ms: 0,
            total: None,
            row_ids: None,
            changes: Some(changes),
        });
    }
    let columns: Vec<String> = (0..statement.column_count())
        .map(|index| {
            statement
                .column_name(index)
                .map(str::to_string)
                .unwrap_or_else(|_| format!("column {}", index + 1))
        })
        .collect();
    let mut rows = statement.query([])?;
    let mut out = Vec::new();
    let mut truncated = false;
    let mut bytes = 0usize;
    while let Some(row) = rows.next()? {
        if out.len() >= limit {
            truncated = true;
            break;
        }
        let mut values = Vec::with_capacity(columns.len());
        let mut cut = false;
        for index in 0..columns.len() {
            values.push(value_to_json(row.get_ref(index)?, &mut cut));
        }
        if cut {
            truncated = true;
        }
        let value = Value::Array(values);
        bytes += serde_json::to_string(&value)
            .map(|text| text.len())
            .unwrap_or(0);
        if bytes > MAX_RESPONSE_BYTES {
            truncated = true;
            break;
        }
        out.push(value);
    }
    Ok(SqliteResult {
        columns,
        rows: out,
        truncated,
        ms: 0,
        total: None,
        row_ids: None,
        changes: None,
    })
}

fn value_to_json(value: ValueRef<'_>, truncated: &mut bool) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) => {
            // JSON numbers stop being exact past 2^53; a big id keeps every digit
            // by arriving as a string instead of a rounded number.
            if number.unsigned_abs() > (1u64 << 53) {
                Value::String(number.to_string())
            } else {
                Value::from(number)
            }
        }
        ValueRef::Real(number) => serde_json::Number::from_f64(number)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ValueRef::Text(bytes) => {
            let text = String::from_utf8_lossy(bytes);
            if text.len() > MAX_CELL_BYTES {
                *truncated = true;
                Value::String(format!("{}…", truncate_chars(&text, MAX_CELL_BYTES)))
            } else {
                Value::String(text.into_owned())
            }
        }
        ValueRef::Blob(bytes) => Value::String(format!("<blob {} bytes>", bytes.len())),
    }
}

fn truncate_chars(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Run one statement off the async workers, with a hard time limit.
///
/// `InterruptHandle` is what makes the limit real: SQLite checks the interrupt
/// flag between row operations, so a runaway recursive query stops instead of
/// holding the worker until it finishes.
pub async fn execute(path: PathBuf, sql: String, limit: usize) -> Result<SqliteResult> {
    execute_mode(path, sql, limit, false).await
}

pub async fn execute_mode(
    path: PathBuf,
    sql: String,
    limit: usize,
    allow_write: bool,
) -> Result<SqliteResult> {
    if allow_write {
        check_one_statement(&sql)?;
    } else {
        check_statement(&sql)?;
    }
    let started = std::time::Instant::now();
    let opened = tokio::task::spawn_blocking({
        let path = path.clone();
        move || {
            if allow_write {
                open_read_write(&path)
            } else {
                open_read_only(&path)
            }
        }
    })
    .await
    .map_err(|error| anyhow!("SQLite task failed: {error}"))??;
    let (connection, interrupt) = opened;
    let mut task =
        tokio::task::spawn_blocking(move || run_statement(&connection, &sql, limit, allow_write));
    tokio::select! {
        result = &mut task => {
            let mut result = result.map_err(|error| anyhow!("SQLite task failed: {error}"))??;
            result.ms = started.elapsed().as_millis() as u64;
            Ok(result)
        }
        _ = tokio::time::sleep(QUERY_TIMEOUT) => {
            interrupt.interrupt();
            let _ = task.await;
            bail!(
                "The query ran longer than {}s and was stopped",
                QUERY_TIMEOUT.as_secs()
            )
        }
    }
}

/// A page of a table, with the table and column names checked first.
pub async fn table_page(
    path: PathBuf,
    table: String,
    limit: usize,
    offset: usize,
    order: Option<String>,
    descending: bool,
    search: Option<String>,
    filters: Vec<SqliteFilter>,
) -> Result<SqliteResult> {
    let check_path = path.clone();
    let check_table = table.clone();
    let check_order = order.clone();
    let (columns, has_rowid) = tokio::task::spawn_blocking(move || {
        let (connection, _) = open_read_only(&check_path)?;
        let columns = table_column_names(&connection, &check_table)?;
        if let Some(order) = &check_order {
            if !columns.iter().any(|column| column == order) {
                bail!("Unknown column: {order}");
            }
        }
        let probe = format!(
            "SELECT rowid FROM {} LIMIT 0",
            quote_identifier(&check_table)
        );
        let has_rowid = connection.prepare(&probe).is_ok();
        Ok::<_, anyhow::Error>((columns, has_rowid))
    })
    .await
    .map_err(|error| anyhow!("SQLite task failed: {error}"))??;
    let search_clause = search
        .as_deref()
        .and_then(|value| search_where(&columns, value));
    let filter_clause = filters_where(&columns, &filters)?;
    let where_clause = combine_where(search_clause, filter_clause);
    // One row past the page tells us whether another page exists; the query
    // runner trims it back to `limit` and raises `truncated`.
    let sql = build_rows_sql_full(
        &table,
        limit + 1,
        offset,
        order.as_deref(),
        descending,
        where_clause.as_deref(),
        has_rowid,
    );
    let mut result = execute(path.clone(), sql, limit).await?;
    if has_rowid
        && result
            .columns
            .first()
            .is_some_and(|name| name == "__pi_star_rowid")
    {
        result.columns.remove(0);
        let mut row_ids = Vec::with_capacity(result.rows.len());
        result.rows = result
            .rows
            .into_iter()
            .map(|row| match row {
                Value::Array(mut values) => {
                    if values.is_empty() {
                        Value::Array(values)
                    } else {
                        row_ids.push(values.remove(0));
                        Value::Array(values)
                    }
                }
                other => other,
            })
            .collect();
        result.row_ids = Some(row_ids);
    }
    let mut count_sql = format!("SELECT count(*) FROM {}", quote_identifier(&table));
    if let Some(clause) = &where_clause {
        count_sql.push_str(&format!(" WHERE {clause}"));
    }
    if let Ok(count) = execute(path, count_sql, 1).await {
        result.total = count
            .rows
            .first()
            .and_then(|row| row.as_array())
            .and_then(|row| row.first())
            .and_then(|value| value.as_u64());
    }
    Ok(result)
}

fn detect_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    let prefix = String::from_utf8_lossy(&bytes[..bytes.len().min(256)]).to_ascii_lowercase();
    if prefix.trim_start().starts_with("<svg")
        || (prefix.contains("<?xml") && prefix.contains("<svg"))
    {
        return Some("image/svg+xml");
    }
    None
}

fn cell_value(value: ValueRef<'_>) -> SqliteCellValue {
    match value {
        ValueRef::Null => SqliteCellValue {
            kind: "null",
            text: Some("NULL".into()),
            base64: None,
            hex: None,
            mime: None,
            size: None,
            truncated: false,
        },
        ValueRef::Integer(number) => SqliteCellValue {
            kind: "number",
            text: Some(number.to_string()),
            base64: None,
            hex: None,
            mime: None,
            size: None,
            truncated: false,
        },
        ValueRef::Real(number) => SqliteCellValue {
            kind: "number",
            text: Some(number.to_string()),
            base64: None,
            hex: None,
            mime: None,
            size: None,
            truncated: false,
        },
        ValueRef::Text(bytes) => {
            let truncated = bytes.len() > MAX_CELL_FETCH_BYTES;
            let slice = &bytes[..bytes.len().min(MAX_CELL_FETCH_BYTES)];
            let text = String::from_utf8_lossy(slice);
            let text = if truncated {
                format!("{}…", truncate_chars(&text, MAX_CELL_FETCH_BYTES))
            } else {
                text.into_owned()
            };
            SqliteCellValue {
                kind: "text",
                text: Some(text),
                base64: None,
                hex: None,
                mime: None,
                size: Some(bytes.len()),
                truncated,
            }
        }
        ValueRef::Blob(bytes) => {
            use base64::Engine;
            let truncated = bytes.len() > MAX_CELL_FETCH_BYTES;
            let slice = &bytes[..bytes.len().min(MAX_CELL_FETCH_BYTES)];
            let mime = detect_mime(slice).map(str::to_string);
            let hex = hex::encode(&slice[..slice.len().min(256)]);
            SqliteCellValue {
                kind: "blob",
                text: None,
                base64: if truncated {
                    None
                } else {
                    Some(base64::engine::general_purpose::STANDARD.encode(slice))
                },
                hex: Some(hex),
                mime,
                size: Some(bytes.len()),
                truncated,
            }
        }
    }
}

/// Read one cell in full (up to `MAX_CELL_FETCH_BYTES`) by its rowid.
pub async fn read_cell(
    path: PathBuf,
    table: String,
    column: String,
    rowid: Value,
) -> Result<SqliteCellValue> {
    let parameter = match rowid {
        Value::Number(number) => match number.as_i64() {
            Some(integer) => rusqlite::types::Value::Integer(integer),
            None => rusqlite::types::Value::Text(number.to_string()),
        },
        Value::String(text) => match text.parse::<i64>() {
            Ok(integer) => rusqlite::types::Value::Integer(integer),
            Err(_) => rusqlite::types::Value::Text(text),
        },
        _ => bail!("That row has no rowid to look up"),
    };
    tokio::task::spawn_blocking(move || {
        let (connection, _) = open_read_only(&path)?;
        let columns = table_column_names(&connection, &table)?;
        if !columns.iter().any(|name| name == &column) {
            bail!("Unknown column: {column}");
        }
        let sql = format!(
            "SELECT {} FROM {} WHERE rowid = ?1 LIMIT 1",
            quote_identifier(&column),
            quote_identifier(&table)
        );
        let cell = connection
            .query_row(&sql, [&parameter], |row| Ok(cell_value(row.get_ref(0)?)))
            .map_err(|error| anyhow!("Could not read cell: {error}"))?;
        Ok(cell)
    })
    .await
    .map_err(|error| anyhow!("SQLite task failed: {error}"))?
}

#[cfg(test)]
mod tests;
