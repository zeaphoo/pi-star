use super::*;

use rusqlite::Connection;
use tempfile::TempDir;

fn fixture() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("dev.db");
    let connection = Connection::open(&path).unwrap();
    connection
        .execute_batch(
            r#"
            CREATE TABLE users (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                score REAL,
                avatar BLOB,
                note TEXT DEFAULT 'none'
            );
            CREATE INDEX idx_users_name ON users(name);
            CREATE TABLE orders (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                total REAL
            );
            CREATE VIEW rich AS SELECT id, name FROM users WHERE score > 10;
            INSERT INTO users (id, name, score, avatar, note) VALUES
                (1, 'ada', 9.5, x'00ff', NULL),
                (2, 'grace', 12.0, NULL, ''),
                (3, 'linus', NULL, NULL, 'hi'),
                (4, 'four', 4.0, NULL, 'four'),
                (5, 'five', 5.0, NULL, NULL);
            "#,
        )
        .unwrap();
    (dir, path)
}

#[test]
fn discovery_finds_sqlite_files_and_skips_build_output() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("data")).unwrap();
    std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
    std::fs::create_dir_all(root.join("target/debug")).unwrap();
    std::fs::create_dir_all(root.join(".hidden")).unwrap();
    for file in [
        "dev.db",
        "data/x.sqlite",
        "data/y.sqlite3",
        "node_modules/pkg/n.db",
        "target/debug/t.db",
        ".hidden/h.db",
        "notes.txt",
    ] {
        std::fs::write(root.join(file), b"x").unwrap();
    }
    let files: Vec<String> = discover(root).into_iter().map(|file| file.path).collect();
    assert_eq!(files, ["data/x.sqlite", "data/y.sqlite3", "dev.db"]);
}

#[test]
fn a_schema_lists_tables_views_columns_indexes_and_keys() {
    let (_dir, path) = fixture();
    let schema = read_schema(&path).unwrap();
    let users = schema
        .objects
        .iter()
        .find(|object| object.name == "users")
        .expect("users");
    assert_eq!(users.kind, "table");
    let name = users
        .columns
        .iter()
        .find(|column| column.name == "name")
        .expect("name column");
    assert!(name.not_null);
    assert_eq!(name.declared_type, "TEXT");
    let note = users
        .columns
        .iter()
        .find(|column| column.name == "note")
        .expect("note column");
    assert_eq!(note.default_value.as_deref(), Some("'none'"));
    assert!(
        users
            .columns
            .iter()
            .any(|column| column.name == "id" && column.primary_key)
    );

    let index = users
        .indexes
        .iter()
        .find(|index| index.name == "idx_users_name")
        .expect("index");
    assert!(!index.unique);
    assert_eq!(index.columns, ["name"]);

    let orders = schema
        .objects
        .iter()
        .find(|object| object.name == "orders")
        .expect("orders");
    let key = orders.foreign_keys.first().expect("foreign key");
    assert_eq!(key.table, "users");
    assert_eq!(key.from, "user_id");
    assert_eq!(key.to.as_deref(), Some("id"));
    assert_eq!(key.on_delete, "CASCADE");

    let view = schema
        .objects
        .iter()
        .find(|object| object.name == "rich")
        .expect("view");
    assert_eq!(view.kind, "view");
    assert!(view.columns.iter().any(|column| column.name == "name"));
}

#[tokio::test]
async fn a_table_page_is_bounded_and_reports_more_rows() {
    let (_dir, path) = fixture();
    let first = table_page(
        path.clone(),
        "users".into(),
        2,
        0,
        Some("id".into()),
        false,
        None,
        Vec::new(),
    )
    .await
    .unwrap();
    assert_eq!(first.rows.len(), 2);
    assert!(first.truncated, "a full page means there is more");
    assert_eq!(first.rows[0][1], "ada");

    let last = table_page(
        path.clone(),
        "users".into(),
        2,
        4,
        Some("id".into()),
        true,
        None,
        Vec::new(),
    )
    .await
    .unwrap();
    assert_eq!(last.rows.len(), 1);
    assert!(!last.truncated);

    // An unknown column is refused before any SQL is built from it.
    assert!(
        table_page(
            path.clone(),
            "users".into(),
            2,
            0,
            Some("drop".into()),
            false,
            None,
            Vec::new(),
        )
        .await
        .is_err()
    );
    assert!(
        table_page(path, "missing".into(), 2, 0, None, false, None, Vec::new())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn values_keep_their_type_null_and_big_integers() {
    let (_dir, path) = fixture();
    let result = execute(
        path,
        "SELECT 1 AS n, NULL AS nul, 1.5 AS r, 'x' AS t, x'00' AS b, \
         9007199254740993 AS big, '' AS empty, 0 AS zero"
            .into(),
        10,
    )
    .await
    .unwrap();
    let row = &result.rows[0];
    assert_eq!(row[0], 1);
    assert!(row[1].is_null());
    assert_eq!(row[2], 1.5);
    assert_eq!(row[3], "x");
    assert_eq!(row[4], "<blob 1 bytes>");
    // Past 2^53 a JSON number would be rounded, so the digit string is kept.
    assert_eq!(row[5], "9007199254740993");
    assert_eq!(row[6], "");
    assert_eq!(row[7], 0);
    assert!(!result.truncated);
}

#[tokio::test]
async fn a_long_cell_is_cut_and_the_result_says_so() {
    let (_dir, path) = fixture();
    let connection = Connection::open(&path).unwrap();
    connection
        .execute(
            "INSERT INTO users (name, note) VALUES (?1, ?2)",
            ["long", &"x".repeat(MAX_CELL_BYTES + 32)],
        )
        .unwrap();
    drop(connection);
    let result = execute(path, "SELECT note FROM users WHERE name = 'long'".into(), 5)
        .await
        .unwrap();
    assert!(result.truncated);
    let cell = result.rows[0][0].as_str().unwrap();
    assert!(cell.ends_with('…'));
    assert!(cell.len() <= MAX_CELL_BYTES + '…'.len_utf8());
}

#[test]
fn schema_keeps_definition_and_triggers() {
    let (_dir, path) = fixture();
    let connection = Connection::open(&path).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER bump_note AFTER UPDATE ON users \
             BEGIN UPDATE users SET note = 'changed' WHERE id = NEW.id; END;",
        )
        .unwrap();
    drop(connection);
    let schema = read_schema(&path).unwrap();
    let users = schema
        .objects
        .iter()
        .find(|object| object.name == "users")
        .expect("users");
    assert!(
        users
            .sql
            .as_deref()
            .is_some_and(|sql| sql.starts_with("CREATE TABLE users"))
    );
    assert_eq!(users.triggers.len(), 1);
    assert_eq!(users.triggers[0].name, "bump_note");
    assert!(
        users.triggers[0]
            .sql
            .as_deref()
            .is_some_and(|sql| sql.contains("AFTER UPDATE"))
    );
    let orders = schema
        .objects
        .iter()
        .find(|object| object.name == "orders")
        .expect("orders");
    assert!(orders.triggers.is_empty());
}

#[tokio::test]
async fn a_table_page_searches_every_column_and_counts_the_match() {
    let (_dir, path) = fixture();
    let filtered = table_page(
        path.clone(),
        "users".into(),
        10,
        0,
        Some("id".into()),
        false,
        Some("gra".into()),
        Vec::new(),
    )
    .await
    .unwrap();
    assert_eq!(filtered.rows.len(), 1);
    assert_eq!(filtered.rows[0][1], "grace");
    assert_eq!(filtered.total, Some(1));

    // LIKE wildcards in the needle are data, not wildcards.
    let literal = table_page(
        path.clone(),
        "users".into(),
        10,
        0,
        None,
        false,
        Some("100%".into()),
        Vec::new(),
    )
    .await
    .unwrap();
    assert!(literal.rows.is_empty());
    assert_eq!(literal.total, Some(0));

    // An empty search is not a filter.
    let all = table_page(
        path,
        "users".into(),
        10,
        0,
        None,
        false,
        Some("  ".into()),
        Vec::new(),
    )
    .await
    .unwrap();
    assert_eq!(all.rows.len(), 5);
    assert_eq!(all.total, Some(5));
}

#[tokio::test]
async fn column_filters_narrow_rows_and_refuse_unknown_columns() {
    let (_dir, path) = fixture();
    let filtered = table_page(
        path.clone(),
        "users".into(),
        10,
        0,
        Some("id".into()),
        false,
        None,
        vec![SqliteFilter {
            column: "name".into(),
            op: "startsWith".into(),
            value: Some("gr".into()),
        }],
    )
    .await
    .unwrap();
    assert_eq!(filtered.rows.len(), 1);
    assert_eq!(filtered.rows[0][1], "grace");
    assert_eq!(filtered.total, Some(1));

    let combined = table_page(
        path.clone(),
        "users".into(),
        10,
        0,
        None,
        false,
        Some("a".into()),
        vec![
            SqliteFilter {
                column: "score".into(),
                op: "gte".into(),
                value: Some("10".into()),
            },
            SqliteFilter {
                column: "note".into(),
                op: "isNotNull".into(),
                value: None,
            },
        ],
    )
    .await
    .unwrap();
    assert_eq!(combined.rows.len(), 1);
    assert_eq!(combined.rows[0][1], "grace");

    assert!(
        table_page(
            path.clone(),
            "users".into(),
            10,
            0,
            None,
            false,
            None,
            vec![SqliteFilter {
                column: "missing".into(),
                op: "equals".into(),
                value: Some("x".into()),
            }],
        )
        .await
        .is_err()
    );
    assert!(
        table_page(
            path,
            "users".into(),
            10,
            0,
            None,
            false,
            None,
            vec![SqliteFilter {
                column: "name".into(),
                op: "bogus".into(),
                value: Some("x".into()),
            }],
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn table_pages_carry_rowids_and_cells_can_be_read_in_full() {
    let (_dir, path) = fixture();
    let page = table_page(
        path.clone(),
        "users".into(),
        10,
        0,
        Some("id".into()),
        false,
        None,
        Vec::new(),
    )
    .await
    .unwrap();
    let rowids = page.row_ids.expect("users has rowids");
    assert_eq!(rowids.len(), page.rows.len());

    let blob = read_cell(
        path.clone(),
        "users".into(),
        "avatar".into(),
        rowids[0].clone(),
    )
    .await
    .unwrap();
    assert_eq!(blob.kind, "blob");
    assert_eq!(blob.size, Some(2));
    assert_eq!(blob.base64.as_deref(), Some("AP8="));
    assert_eq!(blob.hex.as_deref(), Some("00ff"));

    let note = read_cell(
        path.clone(),
        "users".into(),
        "note".into(),
        rowids[0].clone(),
    )
    .await
    .unwrap();
    assert_eq!(note.kind, "null");
    assert_eq!(note.text.as_deref(), Some("NULL"));

    assert!(
        read_cell(path, "users".into(), "missing".into(), rowids[0].clone())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn writing_needs_the_explicit_unlock_and_reports_changes() {
    let (_dir, path) = fixture();
    let sql = "UPDATE users SET note = 'edited' WHERE id = 1".to_string();
    assert!(
        execute_mode(path.clone(), sql.clone(), 10, false)
            .await
            .is_err()
    );
    let result = execute_mode(path.clone(), sql, 10, true).await.unwrap();
    assert_eq!(result.changes, Some(1));
    let read = execute(
        path.clone(),
        "SELECT note FROM users WHERE id = 1".into(),
        5,
    )
    .await
    .unwrap();
    assert_eq!(read.rows[0][0], "edited");

    // Still one statement at a time even when writing is unlocked.
    assert!(
        execute_mode(
            path,
            "DELETE FROM users; DELETE FROM orders".into(),
            10,
            true,
        )
        .await
        .is_err()
    );
}

#[test]
fn schema_reports_index_sql_and_generated_columns() {
    let (_dir, path) = fixture();
    let schema = read_schema(&path).unwrap();
    let users = schema.objects.iter().find(|o| o.name == "users").unwrap();
    let index = users
        .indexes
        .iter()
        .find(|i| i.name == "idx_users_name")
        .unwrap();
    assert!(
        index
            .sql
            .as_deref()
            .is_some_and(|sql| sql.contains("CREATE INDEX"))
    );

    let dir = tempfile::tempdir().unwrap();
    let generated_path = dir.path().join("generated.db");
    let connection = Connection::open(&generated_path).unwrap();
    connection
        .execute_batch("CREATE TABLE t (a INTEGER, b INTEGER GENERATED ALWAYS AS (a * 2) STORED);")
        .unwrap();
    drop(connection);
    let schema = read_schema(&generated_path).unwrap();
    let table = schema.objects.iter().find(|o| o.name == "t").unwrap();
    let generated = table.columns.iter().find(|c| c.name == "b").unwrap();
    assert_eq!(generated.generated.as_deref(), Some("STORED"));
    assert!(
        table
            .columns
            .iter()
            .find(|c| c.name == "a")
            .unwrap()
            .generated
            .is_none()
    );
}

#[test]
fn a_search_clause_escapes_its_literal() {
    let columns = vec!["name".to_string(), "note".to_string()];
    let clause = search_where(&columns, "a'b%").unwrap();
    assert!(clause.contains("name"));
    assert!(clause.contains("note"));
    assert!(clause.contains("ESCAPE"));
    assert!(clause.contains("a''b"));
    assert!(clause.contains("\\%"));
    assert!(search_where(&columns, "   ").is_none());
}

#[test]
fn the_statement_gate_refuses_writes_before_they_run() {
    for sql in [
        "INSERT INTO users (name) VALUES ('x')",
        "UPDATE users SET name = 'x'",
        "delete from users",
        "DROP TABLE users",
        "CREATE TABLE t (id INTEGER)",
        "PRAGMA journal_mode = WAL",
        "PRAGMA writable_schema = ON",
        "ATTACH DATABASE 'x.db' AS other",
        "VACUUM",
        "SELECT 1; DROP TABLE users",
        "WITH x AS (SELECT 1) DELETE FROM users",
        "WITH x AS (SELECT 1) INSERT INTO users (name) SELECT 'x'",
    ] {
        assert!(check_statement(sql).is_err(), "must refuse: {sql}");
    }
    for sql in [
        "SELECT * FROM users",
        "  select 1;  ",
        "WITH x AS (SELECT 1) SELECT * FROM x",
        "EXPLAIN QUERY PLAN SELECT * FROM users",
        "PRAGMA table_info(users)",
        "PRAGMA index_list('users')",
        "VALUES (1, 'a')",
        "TABLE users",
        // A write keyword inside a string is data, not a verb.
        "SELECT 'delete from users' AS note",
        "select 1 -- ; drop table users",
        "select 1 /* ; drop table users */",
    ] {
        assert!(check_statement(sql).is_ok(), "must allow: {sql}");
    }
}

#[test]
fn the_connection_itself_is_read_only() {
    let (_dir, path) = fixture();
    let before = std::fs::read(&path).unwrap();
    let (connection, _) = open_read_only(&path).unwrap();
    assert!(
        connection
            .execute("INSERT INTO users (name) VALUES ('write')", [])
            .is_err()
    );
    assert!(
        connection
            .execute_batch("PRAGMA journal_mode = WAL;")
            .is_err()
    );
    drop(connection);
    let after = std::fs::read(&path).unwrap();
    assert_eq!(
        before, after,
        "a read-only session must not change the file"
    );
}

#[test]
fn the_registry_is_idempotent_and_names_the_file() {
    let (_dir, path) = fixture();
    let dir = path.parent().unwrap();
    let registry = SqliteRegistry::new();
    let first = registry.open(dir, Path::new("dev.db")).unwrap();
    let second = registry.open(dir, Path::new("dev.db")).unwrap();
    assert_eq!(first.id, second.id);
    assert_eq!(first.label, "dev.db");
    assert_eq!(first.tables, 2);
    assert!(registry.get(&first.id).is_some());
    assert!(registry.remove(&first.id));
    assert!(registry.get(&first.id).is_none());
}

#[test]
fn a_file_that_is_not_a_database_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("notes.db"), b"this is not sqlite").unwrap();
    let registry = SqliteRegistry::new();
    assert!(registry.open(dir.path(), Path::new("notes.db")).is_err());
    assert!(registry.open(dir.path(), Path::new("missing.db")).is_err());
}

#[test]
fn an_identifier_is_quoted_not_interpolated() {
    assert_eq!(quote_identifier("users"), "\"users\"");
    assert_eq!(quote_identifier("we\"ird"), "\"we\"\"ird\"");
    assert_eq!(
        build_rows_sql("users", 100, 0, Some("id"), true),
        "SELECT * FROM \"users\" ORDER BY \"id\" DESC LIMIT 100 OFFSET 0"
    );
}

#[test]
fn overlong_text_is_cut_on_a_character_boundary() {
    let text = "中文中文中文";
    assert_eq!(truncate_chars(text, 9), "中文中");
    assert_eq!(truncate_chars("short", 99), "short");
}
