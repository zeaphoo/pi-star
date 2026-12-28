//! Read-only dataset routes for the preview workspace and file viewer.
//!
//! Every response is a bounded page or a single JSON tree page; no route
//! returns a whole file or whole table.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;

use crate::dataset::registry::{MAX_CACHED_TABLE_FILE_BYTES, TableCacheKey};
use crate::dataset::table::{DEFAULT_ROWS, MAX_ROWS, QueryFilter, QueryParams};
use crate::dataset::{self, DatasetFormat, DatasetKind};
use crate::routes::{bad_request, blocking, forbidden, no_store, not_found};
use crate::state::AppState;

const ROUTE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Deserialize)]
pub struct FilesQuery {
    cwd: Option<String>,
}

fn project_root(state: &AppState, cwd: &str) -> Result<PathBuf, Response> {
    let root = PathBuf::from(cwd);
    if !root.is_dir() {
        return Err(bad_request("cwd must be a directory"));
    }
    if !state.roots.is_allowed_existing(&root) {
        return Err(forbidden("Access denied"));
    }
    Ok(root)
}

/// `GET /api/datasets/files?cwd=` — supported data files already in the project.
pub async fn files(
    State(state): State<Arc<AppState>>,
    Query(query): Query<FilesQuery>,
) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("cwd is required");
    };
    let root = match project_root(&state, &cwd) {
        Ok(root) => root,
        Err(response) => return response,
    };
    match blocking(move || dataset::discover(&root)).await {
        Ok(files) => no_store(json!({ "files": files })),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct OpenBody {
    cwd: String,
    path: String,
}

/// `POST /api/datasets/open` — validate a data file and create an in-memory handle.
pub async fn open(State(state): State<Arc<AppState>>, Json(body): Json<OpenBody>) -> Response {
    let root = match project_root(&state, &body.cwd) {
        Ok(root) => root,
        Err(response) => return response,
    };
    let requested = PathBuf::from(&body.path);
    let resolve_root = root.clone();
    let resolved =
        match blocking(move || dataset::resolve_dataset_path(&resolve_root, &requested)).await {
            Ok(Ok(path)) => path,
            Ok(Err(error)) => return bad_request(error.to_string()),
            Err(response) => return response,
        };
    if !state.roots.is_allowed_existing(&resolved) {
        return forbidden("Access denied");
    }
    let registry = state.datasets.clone();
    match blocking(move || registry.open(&root, &resolved)).await {
        Ok(Ok(info)) => no_store(json!({ "dataset": info })),
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct TableQuery {
    limit: Option<u32>,
    offset: Option<u32>,
    sort: Option<String>,
    dir: Option<String>,
    q: Option<String>,
    /// JSON array of `{ column, op, value }` filters.
    filters: Option<String>,
    /// `0` turns the first row into data; defaults to `1` (header).
    header: Option<u8>,
    /// JSON Pointer for a JSON document's object-array node.
    path: Option<String>,
}

fn parse_params(query: TableQuery) -> Result<QueryParams, String> {
    let filters = match query.filters.filter(|raw| !raw.trim().is_empty()) {
        Some(raw) => serde_json::from_str::<Vec<QueryFilter>>(&raw)
            .map_err(|error| format!("Invalid filters: {error}"))?,
        None => Vec::new(),
    };
    Ok(QueryParams {
        limit: query
            .limit
            .map(|value| value as usize)
            .unwrap_or(DEFAULT_ROWS)
            .clamp(1, MAX_ROWS),
        offset: query.offset.unwrap_or(0) as usize,
        sort: query.sort,
        desc: query.dir.as_deref() == Some("desc"),
        q: query.q,
        filters,
        header: query.header != Some(0),
    })
}

/// `GET /api/datasets/{id}/table` — one bounded page of a table view.
pub async fn table(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<TableQuery>,
) -> Response {
    let info = match state.datasets.get(&id) {
        Some(info) => info,
        None => return not_found("Dataset not found"),
    };
    let params = match parse_params(query.clone()) {
        Ok(params) => params,
        Err(error) => return bad_request(error),
    };
    let path = PathBuf::from(&info.path);
    let pointer = query.path.unwrap_or_default();
    let started = tokio::time::Instant::now();
    let registry = state.datasets.clone();
    let format = info.format;
    let work = blocking(move || {
        let key = TableCacheKey {
            pointer: pointer.clone(),
            header: params.header,
        };
        if let Some(data) = registry.cached_table(&id, &key) {
            return crate::dataset::table::query_dataset(&data, params, std::time::Instant::now());
        }
        let cacheable = std::fs::metadata(&path)
            .map(|meta| meta.len() <= MAX_CACHED_TABLE_FILE_BYTES)
            .unwrap_or(false);
        if cacheable {
            let load_guard = registry.lock_table_load();
            if let Some(data) = registry.cached_table(&id, &key) {
                drop(load_guard);
                return crate::dataset::table::query_dataset(
                    &data,
                    params,
                    std::time::Instant::now(),
                );
            }
            let loaded = match format {
                DatasetFormat::Csv | DatasetFormat::Tsv => {
                    crate::dataset::table::load_delimited_dataset(&path, format, params.header)
                }
                DatasetFormat::Jsonl | DatasetFormat::Ndjson => {
                    crate::dataset::table::load_json_lines_dataset(&path)
                }
                DatasetFormat::Json | DatasetFormat::Jsonc | DatasetFormat::Json5 => {
                    crate::dataset::json::load_table_dataset(&path, format, &pointer)
                }
            };
            match loaded {
                Ok(dataset) => {
                    let data = Arc::new(dataset);
                    registry.cache_table(&id, key, data.clone());
                    drop(load_guard);
                    return crate::dataset::table::query_dataset(
                        &data,
                        params,
                        std::time::Instant::now(),
                    );
                }
                Err(error) => {
                    drop(load_guard);
                    return Err(error);
                }
            }
        }
        match format {
            DatasetFormat::Csv
            | DatasetFormat::Tsv
            | DatasetFormat::Jsonl
            | DatasetFormat::Ndjson => crate::dataset::table::query_table(&path, format, params),
            DatasetFormat::Json | DatasetFormat::Jsonc | DatasetFormat::Json5 => {
                crate::dataset::json::table_at(&path, format, &pointer, params)
            }
        }
    });
    match tokio::time::timeout(ROUTE_TIMEOUT, work).await {
        Ok(Ok(Ok(result))) => no_store(json!({ "result": result })),
        Ok(Ok(Err(error))) => bad_request(error),
        Ok(Err(response)) => response,
        Err(_) => {
            let _ = started;
            bad_request("Dataset query timed out")
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct TreeQuery {
    path: Option<String>,
    offset: Option<u32>,
    limit: Option<u32>,
}

/// `GET /api/datasets/{id}/tree` — one page of children of a JSON document node.
pub async fn tree(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<TreeQuery>,
) -> Response {
    let info = match state.datasets.get(&id) {
        Some(info) => info,
        None => return not_found("Dataset not found"),
    };
    if info.kind != DatasetKind::Json {
        return bad_request("This dataset is not a JSON document");
    }
    let pointer = query.path.unwrap_or_default();
    let offset = query.offset.unwrap_or(0) as usize;
    let limit = query.limit.map(|value| value as usize).unwrap_or(500);
    let path = PathBuf::from(&info.path);
    let work = blocking(move || {
        crate::dataset::json::tree_node(&path, info.format, &pointer, offset, limit)
    });
    match tokio::time::timeout(ROUTE_TIMEOUT, work).await {
        Ok(Ok(Ok(node))) => no_store(json!({ "node": node })),
        Ok(Ok(Err(error))) => bad_request(error),
        Ok(Err(response)) => response,
        Err(_) => bad_request("Dataset query timed out"),
    }
}

/// `DELETE /api/datasets/{id}` — release one in-memory handle.
pub async fn close(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> Response {
    if state.datasets.remove(&id) {
        no_store(json!({ "removed": true }))
    } else {
        not_found("Dataset not found")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_query_defaults_header_true_and_validates_filters() {
        let params = parse_params(TableQuery {
            limit: Some(9999),
            offset: None,
            sort: None,
            dir: None,
            q: None,
            filters: None,
            header: None,
            path: None,
        })
        .unwrap();
        assert_eq!(params.limit, MAX_ROWS);
        assert!(params.header);

        let params = parse_params(TableQuery {
            limit: None,
            offset: None,
            sort: None,
            dir: None,
            q: None,
            filters: None,
            header: Some(0),
            path: None,
        })
        .unwrap();
        assert!(!params.header);

        let error = parse_params(TableQuery {
            limit: None,
            offset: None,
            sort: None,
            dir: None,
            q: None,
            filters: Some("not-json".to_string()),
            header: None,
            path: None,
        })
        .unwrap_err();
        assert!(error.contains("Invalid filters"));
    }
}
