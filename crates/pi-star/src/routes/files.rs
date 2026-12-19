use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::body::Body;
use axum::extract::{FromRequest, Multipart, Path as AxumPath, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use serde::Deserialize;
use serde_json::json;

use pi_star_core::files;

use crate::auth::constant_time_eq;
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
            let preview_root = file_path.parent().map(Path::to_path_buf);
            let offset = query.offset.unwrap_or(0);
            match blocking(move || files::read_text_chunk(&read_path, offset)).await {
                Ok(Ok(chunk)) => {
                    let mut value = serde_json::to_value(&chunk).unwrap_or_else(|_| json!({}));
                    // An HTML preview resolves its relative and root-absolute
                    // assets through this directory-scoped URL, because a
                    // `srcdoc` page inherits the app's own base URL and would
                    // otherwise ask the app for `/src/main.jsx`.
                    if chunk.language == "html" {
                        if let Some(root) = &preview_root {
                            value["previewBase"] = json!(preview_base(&state, root));
                        }
                    }
                    no_store(value)
                }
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

/// Where an HTML preview's assets live: one capability URL per directory.
///
/// A `srcdoc` preview has an opaque origin, so every module script, stylesheet
/// or font it fetches is a cross-origin request. The alternative `srcdoc`
/// offers — inheriting the app's own base URL — asks the app for `/src/main.jsx`
/// and gets the app's page or a CORS refusal. This URL gives the page a base of
/// its own file's directory; `routes::files::preview_asset` serves it.
fn preview_base(state: &AppState, root: &Path) -> String {
    format!("/api/preview/{}/", preview_token(state, root))
}

/// `<base64url directory>.<mac>`. The MAC only needs the per-process
/// `auth_token` as its key: a restart invalidates every outstanding URL, and a
/// page that reads its own base cannot recover the key.
fn preview_token(state: &AppState, root: &Path) -> String {
    let text = root.to_string_lossy();
    format!(
        "{}.{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(text.as_bytes()),
        preview_mac(state, &text)
    )
}

fn preview_mac(state: &AppState, root: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(b"pi-star preview asset\0");
    hasher.update(state.auth_token.as_bytes());
    hasher.update([0u8]);
    hasher.update(root.as_bytes());
    hex::encode(hasher.finalize())
}

fn preview_root_from_token(state: &AppState, token: &str) -> Option<PathBuf> {
    let (encoded, mac) = token.split_once('.')?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(encoded)
        .ok()?;
    let root = String::from_utf8(bytes).ok()?;
    let path = Path::new(&root);
    if !path.is_absolute() {
        return None;
    }
    if !constant_time_eq(mac, &preview_mac(state, &root)) {
        return None;
    }
    Some(path.to_path_buf())
}

/// `GET /api/preview/{token}/{*path}`: one file of a previewed page.
///
/// The token is the only authorization, so it is checked first and the
/// request is then held to the same roots as every other file read. Containment
/// is checked after resolving symlinks, because the token names a directory but
/// a link inside it may point elsewhere.
pub async fn preview_asset(
    State(state): State<Arc<AppState>>,
    AxumPath((token, path)): AxumPath<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let Some(root) = preview_root_from_token(&state, &token) else {
        return forbidden("Access denied");
    };
    if !state.roots.is_allowed(&root) {
        return forbidden("Access denied");
    }
    let target = root.join(path.trim_start_matches('/'));
    let Some(target) = state.roots.authorize(&target) else {
        return forbidden("Access denied");
    };
    if !path_within(&target, &pi_star_core::file_access::resolve_existing(&root)) {
        return forbidden("Access denied");
    }
    let mime = files::preview_asset_mime_for(&target);
    let mut response = file_response(&target, mime, &headers, false).await;
    add_preview_headers(&mut response, mime);
    response
}

/// The preflight a module script or a `fetch` with headers may send from the
/// opaque preview origin.
pub async fn preview_asset_preflight() -> Response {
    let mut response = StatusCode::NO_CONTENT.into_response();
    add_preview_headers(&mut response, "");
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, HEAD"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("*"),
    );
    response
}

fn add_preview_headers(response: &mut Response, mime: &str) {
    let headers = response.headers_mut();
    // The preview document is sandboxed without `allow-same-origin`, so its
    // origin serializes as "null". Nothing else is allowed this header.
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("null"),
    );
    headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(
        axum::http::header::HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("cross-origin"),
    );
    // A previewed page may be opened in a new tab by a link in the page. Served
    // on the app's own origin, it must still be sandboxed there, or its scripts
    // would run with the app's privileges.
    if mime.starts_with("text/html")
        || mime == "image/svg+xml"
        || mime.starts_with("application/xml")
        || mime.starts_with("application/xhtml")
    {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox allow-scripts"),
        );
    }
}

fn path_within(target: &Path, root: &Path) -> bool {
    if cfg!(windows) {
        let target = target.to_string_lossy().replace('\\', "/").to_lowercase();
        let root = root.to_string_lossy().replace('\\', "/").to_lowercase();
        target == root || target.starts_with(&format!("{root}/"))
    } else {
        target == root || target.starts_with(root)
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

pub(super) async fn file_response(
    path: &Path,
    mime: &str,
    headers: &HeaderMap,
    attachment: bool,
) -> Response {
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

#[derive(Debug, Deserialize, Default)]
pub struct IndexBrowseQuery {
    cwd: Option<String>,
    path: Option<String>,
}

/// `GET /api/file-index/browse?cwd=/abs/path&path=../other/src`
///
/// The project index holds only the cwd's files; this lists one directory for
/// the composer's @ menu: file and folder names under the typed prefix,
/// capped (`truncated`). Reading a listed file still goes through `/api/files`
/// and its allow-list — the user names the path, the menu never wanders on its
/// own. A prefix that names nothing yet answers no entries rather than an
/// error, since every keystroke is a request.
pub async fn file_index_browse(
    State(_state): State<Arc<AppState>>,
    Query(query): Query<IndexBrowseQuery>,
) -> Response {
    const MAX_PATH_LENGTH: usize = 500;
    const PATH_LISTING_LIMIT: usize = 200;

    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    if !Path::new(&cwd).is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    let Some(raw) = query.path.filter(|value| !value.is_empty()) else {
        return bad_request("path is required");
    };
    // Refused rather than cut: a cut path lists another directory than typed.
    if raw.chars().count() > MAX_PATH_LENGTH {
        return bad_request("path is too long");
    }

    let Some((display_base, name_prefix)) = split_at_path(&raw) else {
        return no_store(json!({ "entries": [], "truncated": false }));
    };
    let directory = if let Some(rest) = display_base.strip_prefix("~/") {
        let Some(home) = pi_star_core::config::home_dir() else {
            return no_store(json!({ "entries": [], "truncated": false }));
        };
        home.join(rest)
    } else if Path::new(&display_base).is_absolute() {
        PathBuf::from(&display_base)
    } else {
        PathBuf::from(&cwd).join(&display_base)
    };

    let listing = blocking(move || -> std::io::Result<(Vec<serde_json::Value>, bool)> {
        let mut entries: Vec<(String, bool, i32)> = Vec::new();
        for entry in std::fs::read_dir(&directory)? {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let name = entry.file_name().to_string_lossy().to_string();
            if name == ".git" || name == ".DS_Store" {
                continue;
            }
            // A symlink to a directory lists as one; a broken one as neither.
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => continue,
            };
            let is_dir = if file_type.is_symlink() {
                match std::fs::metadata(entry.path()) {
                    Ok(meta) => meta.is_dir(),
                    Err(_) => continue,
                }
            } else {
                file_type.is_dir()
            };
            let score = match_name_score(&name, &name_prefix);
            if score > 0 {
                entries.push((name, is_dir, score));
            }
        }
        entries.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| a.0.cmp(&b.0))
        });
        let truncated = entries.len() > PATH_LISTING_LIMIT;
        let entries = entries
            .into_iter()
            .take(PATH_LISTING_LIMIT)
            .map(|(name, is_dir, _)| {
                json!({ "path": format!("{display_base}{name}"), "isDir": is_dir })
            })
            .collect();
        Ok((entries, truncated))
    })
    .await;

    match listing {
        Ok(Ok((entries, truncated))) => {
            no_store(json!({ "entries": entries, "truncated": truncated }))
        }
        // Mid-typing prefixes name no directory yet; without entries that is not an error.
        Ok(Err(error))
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound
                    | std::io::ErrorKind::NotADirectory
                    | std::io::ErrorKind::PermissionDenied
            ) =>
        {
            no_store(json!({ "entries": [], "truncated": false }))
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

/// Whether `value` uses Windows path syntax (`C:\`, `C:/`, `\\host\share`).
fn is_windows_path_syntax(value: &str) -> bool {
    let bytes = value.as_bytes();
    (bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/'))
        || value.starts_with("\\\\")
}

/// The byte index of the last path separator: a backslash separates only
/// inside a Windows-style path.
fn last_path_separator(value: &str) -> Option<usize> {
    let slash = value.rfind('/');
    if is_windows_path_syntax(value) {
        match (slash, value.rfind('\\')) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        }
    } else {
        slash
    }
}

/// Splits a typed @ path into the prefix its entries are displayed under and
/// the part of its last segment already typed: `~/Dev/ap` displays under
/// `~/Dev/` what starts with `ap`. `~`, `.` and `..` name a directory of their
/// own. `None` for a token without a directory part (`src`).
fn split_at_path(raw: &str) -> Option<(String, String)> {
    match raw {
        "~" => return Some(("~/".to_string(), String::new())),
        "." => return Some(("./".to_string(), String::new())),
        ".." => return Some(("../".to_string(), String::new())),
        _ => {}
    }
    let separator = last_path_separator(raw)?;
    Some((
        raw[..=separator].to_string(),
        raw[separator + 1..].to_string(),
    ))
}

/// The TUI's name-match ladder: exact 100, prefix 80, substring 50, letters in
/// order 10.
fn match_name_score(name: &str, segment: &str) -> i32 {
    let lower_name = name.to_lowercase();
    let lower_query = segment.to_lowercase();
    if lower_query.is_empty() {
        return 1;
    }
    if lower_name == lower_query {
        return 100;
    }
    if lower_name.starts_with(&lower_query) {
        return 80;
    }
    if lower_name.contains(&lower_query) {
        return 50;
    }
    let mut needle = lower_query.chars();
    let mut current = needle.next();
    for ch in lower_name.chars() {
        if Some(ch) == current {
            current = needle.next();
            if current.is_none() {
                return 10;
            }
        }
    }
    0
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
