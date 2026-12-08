use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::body::Body;
use axum::extract::{FromRequest, Multipart, Path as AxumPath, Query, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use pi_star_core::files;

use crate::debug_streams::StreamKind;
use crate::routes::{bad_request, blocking, forbidden, internal, no_store, not_found};
use crate::state::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct FileQuery {
    #[serde(rename = "type")]
    kind: Option<String>,
    hidden: Option<String>,
    offset: Option<u64>,
    conflict: Option<String>,
    /// The page that opened a watch stream (`?holder=`, Debug panel only).
    holder: Option<String>,
    /// `1` confirms editing a file outside every project root.
    #[serde(rename = "confirmExternal")]
    confirm_external: Option<String>,
}

/// Whether `target` is one of the directories the server admits (a project/
/// session cwd). Those may be browsed but never renamed or deleted wholesale.
///
/// `same_path` resolves both sides: roots keep the plain spelling, while this
/// target may arrive in either one.
fn is_allowed_root(state: &AppState, target: &Path) -> bool {
    state
        .roots
        .snapshot()
        .iter()
        .any(|root| pi_star_core::project::same_path(root, target))
}

/// `DELETE /api/files/{*path}`: remove a file, a symlink or a directory tree.
pub async fn delete_file(
    State(state): State<Arc<AppState>>,
    AxumPath(path): AxumPath<String>,
) -> Response {
    let target = api_path_to_path(&path);
    if !state.roots.is_allowed(&target) || !state.roots.is_allowed_existing(&target) {
        return forbidden("Access denied");
    }
    if is_allowed_root(&state, &target) {
        return bad_request("Refusing to delete a project root");
    }
    let path_for_delete = target.clone();
    match blocking(move || files::delete_entry(&path_for_delete)).await {
        Ok(Ok(())) => no_store(json!({"deleted": true})),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct RenameBody {
    name: String,
}

#[derive(Debug, Deserialize)]
pub struct MoveBody {
    #[serde(rename = "destination")]
    destination: String,
}

#[derive(Debug, Deserialize)]
pub struct WriteEditBody {
    text: String,
    base: String,
}

fn edit_write_error(error: &files::EditWriteError) -> Response {
    let status = StatusCode::from_u16(error.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut body = json!({"reason": error.reason, "error": error.message});
    if let Some(sha256) = &error.sha256 {
        body["sha256"] = json!(sha256);
    }
    (status, Json(body)).into_response()
}

pub async fn get_file(
    State(state): State<Arc<AppState>>,
    AxumPath(path): AxumPath<String>,
    Query(query): Query<FileQuery>,
    headers: HeaderMap,
) -> Response {
    let file_path = api_path_to_path(&path);
    let kind = query.kind.as_deref().unwrap_or("list");
    if kind == "edit" {
        let read_path = file_path.clone();
        let external = !state.roots.is_allowed_existing(&file_path);
        return match blocking(move || files::read_text_for_edit(&read_path)).await {
            Ok(info) => {
                let mut value = serde_json::to_value(info).unwrap_or_else(|_| json!({}));
                value["external"] = json!(external);
                no_store(value)
            }
            Err(response) => response,
        };
    }
    if !state.roots.is_allowed(&file_path) {
        return forbidden("Access denied");
    }
    let exists = file_path.exists();
    if !exists && kind != "watch" {
        return not_found("Not found");
    }
    let authorization_path = if exists {
        file_path.clone()
    } else {
        file_path.parent().unwrap_or(&file_path).to_path_buf()
    };
    if !state.roots.is_allowed_existing(&authorization_path) {
        return forbidden("Access denied");
    }
    match kind {
        "list" => {
            let show_hidden = query.hidden.as_deref() == Some("1");
            let list_path = file_path.clone();
            match blocking(move || files::list_directory(&list_path, show_hidden)).await {
                Ok(Ok(list)) => no_store(list),
                Ok(Err(error)) => internal(error),
                Err(response) => response,
            }
        }
        "read" => {
            // Only media the browser renders from a raw response is served as
            // bytes. Everything else goes through the JSON text chunk, which
            // also reports genuinely binary files. The decision comes from the
            // extension table, never from a guessed MIME type: `mime_guess`
            // calls a `.ts` (TypeScript) file `video/vnd.dlna.mpeg-tts`, and the
            // viewer then tried to parse its source as JSON.
            if let Some(mime) = files::media_mime_for(&file_path) {
                return file_response(&file_path, mime, &headers, false).await;
            }
            let read_path = file_path.clone();
            let offset = query.offset.unwrap_or(0);
            match blocking(move || files::read_text_chunk(&read_path, offset)).await {
                Ok(Ok(chunk)) => no_store(chunk),
                Ok(Err(error)) => internal(error),
                Err(response) => response,
            }
        }
        "download" => {
            let mime = files::download_mime_for(&file_path);
            file_response(&file_path, &mime, &headers, true).await
        }
        "meta" => {
            let meta_path = file_path.clone();
            match blocking(move || files::file_meta(&meta_path)).await {
                Ok(Ok(meta)) => no_store(meta),
                Ok(Err(error)) => internal(error),
                Err(response) => response,
            }
        }
        "preview" => {
            if file_path.extension().and_then(|ext| ext.to_str()) != Some("docx") {
                return bad_request("Preview not available for this file type");
            }
            let preview_path = file_path.clone();
            match blocking(move || files::docx_preview(&preview_path)).await {
                Ok(Ok(html)) => (
                    StatusCode::OK,
                    [
                        (header::CONTENT_TYPE, "text/html; charset=utf-8".to_string()),
                        (header::CACHE_CONTROL, "no-cache".to_string()),
                        (
                            header::CONTENT_SECURITY_POLICY,
                            "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'".to_string(),
                        ),
                        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
                    ],
                    html,
                )
                    .into_response(),
                Ok(Err(error)) => internal(error),
                Err(response) => response,
            }
        }
        "watch" => watch_file(file_path, query, headers, state.debug_streams.clone()).await,
        _ => bad_request("Invalid file request type"),
    }
}

/// A single `bytes=` range. `Ok(None)` means no range; `Err(())` means the
/// header must not be answered with the whole file (RFC 9110 wants 416).
fn parse_byte_range(range: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(range) = range else {
        return Ok(None);
    };
    let Some(spec) = range.strip_prefix("bytes=") else {
        return Err(());
    };
    let Some((from, to)) = spec.split_once('-') else {
        return Err(());
    };
    if from.is_empty() && to.is_empty() {
        return Err(());
    }
    if from.is_empty() {
        let suffix = to.parse::<u64>().map_err(|_| ())?;
        let start = size.saturating_sub(suffix);
        let end = size.saturating_sub(1);
        if start > end || start >= size {
            return Err(());
        }
        return Ok(Some((start, end)));
    }
    let start = from.parse::<u64>().map_err(|_| ())?;
    if start >= size {
        return Err(());
    }
    let end = if to.is_empty() {
        size - 1
    } else {
        to.parse::<u64>().map_err(|_| ())?.min(size - 1)
    };
    if end < start {
        return Err(());
    }
    Ok(Some((start, end)))
}

async fn file_response(path: &Path, mime: &str, headers: &HeaderMap, attachment: bool) -> Response {
    let meta_path = path.to_path_buf();
    let metadata = match blocking(move || std::fs::metadata(&meta_path)).await {
        Ok(Ok(metadata)) => metadata,
        Ok(Err(_)) => return not_found("Not found"),
        Err(response) => return response,
    };
    if !metadata.is_file() {
        return bad_request("Not a file");
    }
    let size = metadata.len();
    let range_header = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    if size == 0 {
        if range_header.is_some() {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, "bytes */0".to_string())],
            )
                .into_response();
        }
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, 0)
            .body(Body::empty())
            .unwrap_or_else(|error| internal(error));
    }
    let (start, end, status) = match parse_byte_range(range_header, size) {
        Ok(None) => (0, size - 1, StatusCode::OK),
        Ok(Some((start, end))) => (start, end, StatusCode::PARTIAL_CONTENT),
        Err(()) => {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{size}"))],
            )
                .into_response();
        }
    };
    let open_path = path.to_path_buf();
    let file = match blocking(move || std::fs::File::open(&open_path)).await {
        Ok(Ok(file)) => file,
        Ok(Err(error)) => return internal(error),
        Err(response) => return response,
    };
    let mut file = tokio::fs::File::from_std(file);
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return internal("could not seek file");
    }
    let reader = file.take(end - start + 1);
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(reader));
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, end - start + 1);
    if status == StatusCode::PARTIAL_CONTENT {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    if attachment {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!(
                "attachment; filename=\"{}\"",
                path.file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("file")
            ),
        );
    }
    builder.body(body).unwrap_or_else(|error| internal(error))
}

async fn watch_file(
    path: PathBuf,
    query: FileQuery,
    headers: HeaderMap,
    streams: Arc<crate::debug_streams::DebugStreams>,
) -> Response {
    let stream_handle = streams.register(StreamKind::FileWatch, None, query.holder, &headers);
    let stream = async_stream::stream! {
        let mut last = match blocking({
            let path = path.clone();
            move || files::modified_version(&path)
        })
        .await
        {
            Ok(version) => version,
            Err(_) => None,
        };
        stream_handle.connected();
        yield Ok::<_, std::convert::Infallible>(
            axum::response::sse::Event::default().event("connected").data(json!({"filePath": path.to_string_lossy()}).to_string())
        );
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        loop {
            interval.tick().await;
            let next = match blocking({
                let path = path.clone();
                move || files::modified_version(&path)
            })
            .await
            {
                Ok(version) => version,
                Err(_) => None,
            };
            if next != last {
                last = next.clone();
                let payload = match next {
                    Some((size, mtime)) => json!({"size": size, "mtime": mtime}),
                    None => json!({"size": 0, "mtime": chrono::Utc::now().to_rfc3339()}),
                };
                stream_handle.write();
                yield Ok(axum::response::sse::Event::default().event("change").data(payload.to_string()));
            }
        }
    };
    axum::response::sse::Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response()
}

pub async fn post_file(
    State(state): State<Arc<AppState>>,
    AxumPath(path): AxumPath<String>,
    Query(query): Query<FileQuery>,
    request: Request,
) -> Response {
    let directory = api_path_to_path(&path);
    let kind = query.kind.as_deref().unwrap_or("upload");
    if kind == "write" {
        let external = !state.roots.is_allowed_existing(&directory);
        let confirmed = query
            .confirm_external
            .as_deref()
            .is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true"));
        if external && !confirmed {
            return forbidden("Editing outside the project needs confirmation");
        }
        let body = match Json::<WriteEditBody>::from_request(request, &state).await {
            Ok(body) => body.0,
            Err(error) => return bad_request(error.to_string()),
        };
        let write_path = directory.clone();
        return match blocking(move || files::write_text_edit(&write_path, &body.text, &body.base))
            .await
        {
            Ok(Ok(result)) => no_store(result),
            Ok(Err(error)) => match error.downcast_ref::<files::EditWriteError>() {
                Some(edit) => edit_write_error(edit),
                None => internal(error),
            },
            Err(response) => response,
        };
    }
    if !state.roots.is_allowed(&directory) {
        return forbidden("Access denied");
    }
    if kind == "rename" {
        if !state.roots.is_allowed(&directory) || !state.roots.is_allowed_existing(&directory) {
            return forbidden("Access denied");
        }
        if is_allowed_root(&state, &directory) {
            return bad_request("Refusing to rename a project root");
        }
        let body = match Json::<RenameBody>::from_request(request, &state).await {
            Ok(body) => body.0,
            Err(error) => return bad_request(error.to_string()),
        };
        let destination = directory
            .parent()
            .map(|parent| parent.join(body.name.trim()));
        if let Some(destination) = &destination {
            if !state.roots.is_allowed(destination) {
                return forbidden("Access denied");
            }
        }
        let source = directory.clone();
        let new_name = body.name;
        return match blocking(move || files::rename_entry(&source, &new_name)).await {
            Ok(Ok(path)) => no_store(json!({"path": path.to_string_lossy()})),
            Ok(Err(error)) => bad_request(error.to_string()),
            Err(response) => response,
        };
    }
    if kind == "mkdir" {
        if !state.roots.is_allowed(&directory) || !state.roots.is_allowed_existing(&directory) {
            return forbidden("Access denied");
        }
        let body = match Json::<RenameBody>::from_request(request, &state).await {
            Ok(body) => body.0,
            Err(error) => return bad_request(error.to_string()),
        };
        let parent = directory.clone();
        let name = body.name;
        return match blocking(move || files::create_directory(&parent, &name)).await {
            Ok(Ok(path)) => no_store(json!({"path": path.to_string_lossy()})),
            Ok(Err(error)) => bad_request(error.to_string()),
            Err(response) => response,
        };
    }
    if kind == "move" {
        // The entry is addressed by its own path; the body names the folder it
        // moves into. Both sides must stay inside the allowed roots, and a
        // project root cannot be moved away.
        if !state.roots.is_allowed(&directory) || !state.roots.is_allowed_existing(&directory) {
            return forbidden("Access denied");
        }
        if is_allowed_root(&state, &directory) {
            return bad_request("Refusing to move a project root");
        }
        let body = match Json::<MoveBody>::from_request(request, &state).await {
            Ok(body) => body.0,
            Err(error) => return bad_request(error.to_string()),
        };
        let destination = PathBuf::from(body.destination.trim());
        if !destination.is_absolute() {
            return bad_request("destination must be an absolute path");
        }
        if !state.roots.is_allowed(&destination) || !state.roots.is_allowed_existing(&destination) {
            return forbidden("Access denied");
        }
        let source = directory.clone();
        return match blocking(move || files::move_entry(&source, &destination)).await {
            Ok(Ok(path)) => no_store(json!({"path": path.to_string_lossy()})),
            Ok(Err(error)) => bad_request(error.to_string()),
            Err(response) => response,
        };
    }
    if kind == "allow-link" {
        let body = match Json::<AllowLinkBody>::from_request(request, &state).await {
            Ok(body) => body.0,
            Err(error) => return bad_request(error.to_string()),
        };
        if !directory.exists() {
            return not_found("Link not found");
        }
        let target = PathBuf::from(&body.target);
        if !target.is_dir() {
            return bad_request("target must be an existing directory");
        }
        state.roots.add(&target);
        return no_store(json!({ "path": target.to_string_lossy() }));
    }
    let meta_dir = directory.clone();
    let metadata = match blocking(move || std::fs::metadata(&meta_dir)).await {
        Ok(Ok(metadata)) => metadata,
        Ok(Err(_)) => return not_found("Upload directory not found"),
        Err(response) => return response,
    };
    if !metadata.is_dir() {
        return bad_request("Upload target is not a directory");
    }
    if !state.roots.is_allowed_existing(&directory) {
        return forbidden("Access denied");
    }
    if kind == "upload-check" {
        #[derive(Deserialize)]
        struct CheckBody {
            #[serde(rename = "fileNames", default)]
            file_names: Vec<String>,
            /// Each file's path inside the upload folder (`folder/sub/name`).
            #[serde(default)]
            paths: Vec<String>,
        }
        let body = match Json::<CheckBody>::from_request(request, &state).await {
            Ok(body) => body.0,
            Err(error) => return bad_request(error.to_string()),
        };
        let inspect_dir = directory.clone();
        let paths = if body.paths.is_empty() {
            body.file_names
        } else {
            body.paths
        };
        if let Err(error) = files::validate_upload_paths(&paths) {
            return bad_request(error.to_string());
        }
        let (conflicts, non_replaceable) =
            match blocking(move || files::inspect_upload_targets(&inspect_dir, &paths)).await {
                Ok(result) => result,
                Err(response) => return response,
            };
        return no_store(json!({"conflicts": conflicts, "nonReplaceable": non_replaceable}));
    }
    let mut multipart = match Multipart::from_request(request, &state).await {
        Ok(multipart) => multipart,
        Err(error) => return bad_request(error.to_string()),
    };
    let strategy = query.conflict.as_deref().unwrap_or("error");
    let mut uploaded = Vec::new();
    let mut skipped = Vec::new();
    let mut errors = Vec::new();
    let mut total = 0usize;
    // `paths` may arrive before or after the files it names, so the fields are
    // collected first and matched by order.
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut paths: Vec<String> = Vec::new();
    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or_default().to_string();
        if name == "paths" {
            match field.text().await {
                Ok(value) => paths.push(value),
                Err(error) => return bad_request(error.to_string()),
            }
            continue;
        }
        let Some(file_name) = field.file_name().map(str::to_owned) else {
            continue;
        };
        let data = match field.bytes().await {
            Ok(data) => data,
            Err(error) => {
                errors.push(json!({"name": file_name, "error": error.to_string()}));
                continue;
            }
        };
        total += data.len();
        if total > files::MAX_UPLOAD_TOTAL_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({"error": "Uploads must total 100MB or less"})),
            )
                .into_response();
        }
        files.push((file_name, data.to_vec()));
    }
    if !paths.is_empty() && paths.len() != files.len() {
        return bad_request("paths must name each file");
    }
    let upload_paths: Vec<String> = if paths.is_empty() {
        files.iter().map(|(name, _)| name.clone()).collect()
    } else {
        paths
    };
    if let Err(error) = files::validate_upload_paths(&upload_paths) {
        return bad_request(error.to_string());
    }
    let inspect_dir = directory.clone();
    let inspect_paths = upload_paths.clone();
    let (conflicts, non_replaceable) =
        match blocking(move || files::inspect_upload_targets(&inspect_dir, &inspect_paths)).await {
            Ok(result) => result,
            Err(response) => return response,
        };
    if strategy == "error" && !conflicts.is_empty() {
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "One or more files already exist",
                "conflicts": conflicts,
                "nonReplaceable": non_replaceable,
            })),
        )
            .into_response();
    }
    let conflict_set: std::collections::HashSet<&String> = conflicts.iter().collect();
    let non_replaceable_set: std::collections::HashSet<&String> = non_replaceable.iter().collect();
    // Files this upload wrote, by identity: on a case-insensitive disk `a.txt`
    // and `A.txt` are one file, so the second never replaces the first.
    let mut written: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (index, (file_name, data)) in files.into_iter().enumerate() {
        let upload_path = upload_paths[index].clone();
        let exists = conflict_set.contains(&upload_path);
        if exists && strategy == "skip" {
            skipped.push(upload_path);
            continue;
        }
        if exists && non_replaceable_set.contains(&upload_path) {
            errors.push(json!({"name": upload_path, "error": "Cannot replace a directory or symbolic link"}));
            continue;
        }
        // A name gone since the check has no identity: it is written again, as
        // a fresh write is. Only a file this upload already wrote is refused.
        if exists
            && files::file_identity(&directory.join(&upload_path))
                .is_some_and(|key| written.contains(&key))
        {
            errors.push(json!({"name": upload_path, "error": "Already exists"}));
            continue;
        }
        let upload_dir = directory.clone();
        let upload_name = upload_path.clone();
        match blocking(move || files::write_upload(&upload_dir, &upload_name, &data, exists)).await
        {
            Ok(Ok(path)) => {
                if let Some(key) = files::file_identity(&path) {
                    written.insert(key);
                }
                uploaded.push(path.to_string_lossy().into_owned());
            }
            Ok(Err(error)) => errors.push(json!({"name": upload_path, "error": error.to_string()})),
            Err(response) => return response,
        }
        let _ = file_name;
    }
    no_store(json!({"uploaded": uploaded, "skipped": skipped, "errors": errors}))
}

#[derive(Debug, Deserialize)]
pub struct AllowLinkBody {
    target: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct IndexQuery {
    cwd: Option<String>,
    q: Option<String>,
}

pub async fn file_index(
    State(state): State<Arc<AppState>>,
    Query(query): Query<IndexQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let query_text = query.q.unwrap_or_default();
    let query_is_empty = query_text.is_empty();
    let index_cwd = cwd.clone();
    match blocking(move || files::index_files(&index_cwd, &query_text)).await {
        Ok(Ok((files, truncated))) if query_is_empty => {
            no_store(json!({ "files": files, "truncated": truncated }))
        }
        Ok(Ok((files, _))) => no_store(json!({
            "matches": files.into_iter().map(|path| json!({"path": path, "isDir": false})).collect::<Vec<_>>()
        })),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

fn api_path_to_path(path: &str) -> PathBuf {
    // A caller may send either spelling of a Windows folder; the
    // extended-length one would otherwise be read as a relative POSIX path.
    let plain = pi_star_core::config::simplify_path(Path::new(path.trim_start_matches('/')));
    let text = plain.to_string_lossy();
    if cfg!(windows) && text.len() >= 2 && text.as_bytes()[1] == b':' {
        PathBuf::from(text.into_owned())
    } else {
        PathBuf::from(format!("/{text}"))
    }
}

#[cfg(test)]
mod tests {
    use super::parse_byte_range;

    #[test]
    fn parses_single_byte_ranges() {
        assert_eq!(parse_byte_range(None, 100), Ok(None));
        assert_eq!(parse_byte_range(Some("bytes=0-9"), 100), Ok(Some((0, 9))));
        assert_eq!(parse_byte_range(Some("bytes=90-"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_byte_range(Some("bytes=-10"), 100), Ok(Some((90, 99))));
        assert_eq!(
            parse_byte_range(Some("bytes=0-999"), 100),
            Ok(Some((0, 99)))
        );
    }

    #[test]
    fn rejects_ranges_with_no_usable_bounds() {
        assert_eq!(parse_byte_range(Some("bytes=-"), 100), Err(()));
        assert_eq!(parse_byte_range(Some("bytes=abc-def"), 100), Err(()));
        assert_eq!(parse_byte_range(Some("items=0-1"), 100), Err(()));
        assert_eq!(parse_byte_range(Some("bytes=100-"), 100), Err(()));
        assert_eq!(parse_byte_range(Some("bytes=20-10"), 100), Err(()));
        assert_eq!(parse_byte_range(Some("bytes=-0"), 100), Err(()));
        assert_eq!(parse_byte_range(Some("bytes=0-0"), 0), Err(()));
    }
}
