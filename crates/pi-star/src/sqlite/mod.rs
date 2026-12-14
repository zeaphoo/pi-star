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
pub struct SqliteColumn {
    pub name: String,
    #[serde(rename = "type")]
    pub declared_type: String,
    pub not_null: bool,
    pub primary_key: bool,
    #[serde(rename = "default")]
    pub default_value: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteIndex {
    pub name: String,
    pub unique: bool,
    pub origin: String,
    pub columns: Vec<String>,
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
pub struct SqliteObject {
    pub name: String,
    pub kind: &'static str,
    pub columns: Vec<SqliteColumn>,
    pub indexes: Vec<SqliteIndex>,
    pub foreign_keys: Vec<SqliteForeignKey>,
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

/// Open the file read-only and pin the connection there: the flag stops SQLite
/// from writing at all, and `query_only` is a second wall for a path that would
/// bypass the flag.
fn open_read_only(path: &Path) -> Result<(Connection, rusqlite::InterruptHandle)> {
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| anyhow!("Could not open {}: {error}", path.display()))?;
    connection.busy_timeout(Duration::from_millis(2000))?;
    connection.execute_batch("PRAGMA query_only = ON;")?;
    let handle = connection.get_interrupt_handle();
    Ok((connection, handle))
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
    let objects = connection
        .prepare(
            "SELECT name, type FROM sqlite_master \
             WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' \
             ORDER BY type = 'view', name",
        )?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::with_capacity(objects.len());
    for (name, kind) in objects {
        out.push(SqliteObject {
            columns: table_columns(&connection, &name)?,
            indexes: table_indexes(&connection, &name)?,
            foreign_keys: table_foreign_keys(&connection, &name)?,
            kind: if kind == "view" { "view" } else { "table" },
            name,
        });
    }
    Ok(SqliteSchema { objects: out })
}

fn table_columns(connection: &Connection, table: &str) -> Result<Vec<SqliteColumn>> {
    let mut statement = connection
        .prepare("SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info(?1)")?;
    let columns = statement
        .query_map([table], |row| {
            Ok(SqliteColumn {
                name: row.get(0)?,
                declared_type: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                not_null: row.get::<_, i64>(2)? != 0,
                default_value: row.get(3)?,
                primary_key: row.get::<_, i64>(4)? != 0,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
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
        out.push(SqliteIndex {
            name,
            unique,
            origin,
            columns,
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
pub fn build_rows_sql(
    table: &str,
    limit: usize,
    offset: usize,
    order: Option<&str>,
    descending: bool,
) -> String {
    let mut sql = format!("SELECT * FROM {}", quote_identifier(table));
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

pub fn run_query(connection: &Connection, sql: &str, limit: usize) -> Result<SqliteResult> {
    let mut statement = connection
        .prepare(sql)
        .map_err(|error| anyhow!("{error}"))?;
    // The authoritative check: SQLite itself says whether this reads or writes.
    if !statement.readonly() {
        bail!("Only read-only statements can run here");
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
    check_statement(&sql)?;
    let started = std::time::Instant::now();
    let opened = tokio::task::spawn_blocking({
        let path = path.clone();
        move || open_read_only(&path).map(|(connection, handle)| (connection, handle))
    })
    .await
    .map_err(|error| anyhow!("SQLite task failed: {error}"))??;
    let (connection, interrupt) = opened;
    let mut task = tokio::task::spawn_blocking(move || run_query(&connection, &sql, limit));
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
) -> Result<SqliteResult> {
    let check_path = path.clone();
    let check_table = table.clone();
    let check_order = order.clone();
    tokio::task::spawn_blocking(move || {
        let (connection, _) = open_read_only(&check_path)?;
        let columns = table_column_names(&connection, &check_table)?;
        if let Some(order) = &check_order {
            if !columns.iter().any(|column| column == order) {
                bail!("Unknown column: {order}");
            }
        }
        Ok::<_, anyhow::Error>(())
    })
    .await
    .map_err(|error| anyhow!("SQLite task failed: {error}"))??;
    // One row past the page tells us whether another page exists; the query
    // runner trims it back to `limit` and raises `truncated`.
    let sql = build_rows_sql(&table, limit + 1, offset, order.as_deref(), descending);
    execute(path, sql, limit).await
}

#[cfg(test)]
mod tests;
