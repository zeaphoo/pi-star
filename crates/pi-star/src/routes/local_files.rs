//! Local filesystem paths dragged from a native file manager on WebKitGTK.
//!
//! WebKitGTK can expose a file drop as a `file://` URI in `text/html` or
//! `text/uri-list` rather than a `File` object. The page resolves those paths
//! through these routes and builds the same `File`/folder objects it receives
//! from other browsers, so the upload and attachment paths stay shared.
//!
//! Only loopback clients may call them: the path names a file on the machine
//! running this server, which only makes sense for a browser on the same
//! machine. A server exposed over the network must not become a file reader.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use axum::Json;
use axum::extract::{ConnectInfo, Extension, Query};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use serde::{Deserialize, Serialize};

use pi_star_core::files;

use super::files::file_response;
use crate::routes::{bad_request, blocking, forbidden, json_error, no_store, not_found};

#[derive(Debug, Deserialize)]
pub struct LocalPathBody {
    path: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct LocalContentQuery {
    path: Option<String>,
}

#[derive(Debug, Serialize)]
struct LocalStat {
    kind: &'static str,
    name: String,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entries: Option<Vec<LocalStat>>,
}

/// Whether this request is local to the machine running the server.
///
/// `None` is an in-process router used by tests; the server always installs
/// `ConnectInfo` when it binds its listener.
fn local_peer(peer: Option<Extension<ConnectInfo<SocketAddr>>>) -> bool {
    let Some(Extension(ConnectInfo(address))) = peer else {
        return true;
    };
    address.ip().to_canonical().is_loopback()
}

fn parse_local_path(raw: &str) -> Result<PathBuf, &'static str> {
    if raw.is_empty() || raw.contains('\0') {
        return Err("path must be a non-empty local path");
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err("path must be absolute");
    }
    Ok(path)
}

fn local_file_stat(path: &Path) -> anyhow::Result<LocalStat> {
    let metadata = std::fs::metadata(path)?;
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let path_text = path.to_string_lossy().into_owned();
    if metadata.is_dir() {
        let mut entries = Vec::new();
        for entry in std::fs::read_dir(path)? {
            let entry = entry?;
            let entry_path = entry.path();
            let file_type = entry.file_type()?;
            let is_file = if file_type.is_dir() {
                false
            } else if file_type.is_file() {
                true
            } else if file_type.is_symlink() {
                match std::fs::metadata(&entry_path) {
                    Ok(target) if target.is_file() => true,
                    _ => continue,
                }
            } else {
                continue;
            };
            let entry_name = entry.file_name().to_string_lossy().into_owned();
            let entry_path_text = entry_path.to_string_lossy().into_owned();
            if is_file {
                let size = std::fs::metadata(&entry_path)?.len();
                entries.push(LocalStat {
                    kind: "file",
                    name: entry_name,
                    path: entry_path_text,
                    size: Some(size),
                    mime: Some(files::download_mime_for(&entry_path)),
                    entries: None,
                });
            } else {
                entries.push(LocalStat {
                    kind: "dir",
                    name: entry_name,
                    path: entry_path_text,
                    size: None,
                    mime: None,
                    entries: None,
                });
            }
        }
        entries.sort_by(|left, right| left.name.cmp(&right.name));
        Ok(LocalStat {
            kind: "dir",
            name,
            path: path_text,
            size: None,
            mime: None,
            entries: Some(entries),
        })
    } else if metadata.is_file() {
        Ok(LocalStat {
            kind: "file",
            name,
            path: path_text,
            size: Some(metadata.len()),
            mime: Some(files::download_mime_for(path)),
            entries: None,
        })
    } else {
        Err(anyhow::anyhow!("Not a file or folder"))
    }
}

/// `POST /api/local-files/stat`: one dropped path's metadata or directory listing.
pub async fn stat(
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    Json(body): Json<LocalPathBody>,
) -> Response {
    if !local_peer(peer) {
        return forbidden("Local file drops are only available on loopback");
    }
    let path = match parse_local_path(&body.path) {
        Ok(path) => path,
        Err(message) => return bad_request(message),
    };
    let stat_path = path.clone();
    match blocking(move || local_file_stat(&stat_path)).await {
        Ok(Ok(value)) => no_store(value),
        Ok(Err(error)) => not_found(error.to_string()),
        Err(response) => response,
    }
}

/// `GET /api/local-files/content?path=`: a local file's bytes for a drag drop.
pub async fn content(
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    Query(query): Query<LocalContentQuery>,
    headers: HeaderMap,
) -> Response {
    if !local_peer(peer) {
        return forbidden("Local file drops are only available on loopback");
    }
    let Some(raw_path) = query.path else {
        return bad_request("path is required");
    };
    let path = match parse_local_path(&raw_path) {
        Ok(path) => path,
        Err(message) => return bad_request(message),
    };
    let meta_path = path.clone();
    match blocking(move || std::fs::metadata(&meta_path)).await {
        Ok(Ok(metadata)) if metadata.is_file() => {
            if metadata.len() > files::MAX_UPLOAD_TOTAL_BYTES as u64 {
                return json_error(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Local dropped files must be 100MB or less",
                );
            }
        }
        Ok(Ok(_)) => return bad_request("Not a file"),
        Ok(Err(_)) => return not_found("Not found"),
        Err(response) => return response,
    }
    let mime = files::download_mime_for(&path);
    file_response(&path, &mime, &headers, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_stat_lists_files_and_folders() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::write(root.join("photo.png"), b"png").unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        std::fs::write(root.join(".hidden"), b"dot").unwrap();

        let stat = local_file_stat(root).unwrap();
        assert_eq!(stat.kind, "dir");
        assert_eq!(stat.name, root.file_name().unwrap().to_string_lossy());
        let entries = stat.entries.unwrap();
        let names: Vec<_> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, [".hidden", "photo.png", "src"]);
        let photo = entries.iter().find(|entry| entry.name == "photo.png").unwrap();
        assert_eq!(photo.kind, "file");
        assert_eq!(photo.size, Some(3));
        assert_eq!(photo.mime.as_deref(), Some("image/png"));
        let src = entries.iter().find(|entry| entry.name == "src").unwrap();
        assert_eq!(src.kind, "dir");
    }

    #[test]
    fn local_paths_must_be_absolute_and_free_of_nuls() {
        assert!(parse_local_path("").is_err());
        assert!(parse_local_path("relative/file.png").is_err());
        assert!(parse_local_path("/tmp/a\0b").is_err());
        assert_eq!(
            parse_local_path("/tmp/a b.png").unwrap(),
            PathBuf::from("/tmp/a b.png")
        );
    }

    #[test]
    fn only_loopback_peers_may_read_local_paths() {
        let local: SocketAddr = "127.0.0.1:4567".parse().unwrap();
        let remote: SocketAddr = "192.168.1.20:4567".parse().unwrap();
        assert!(local_peer(Some(Extension(ConnectInfo(local)))));
        assert!(!local_peer(Some(Extension(ConnectInfo(remote)))));
        assert!(local_peer(None));
    }

    #[tokio::test]
    async fn local_routes_serve_files_to_loopback_and_refuse_remote_peers() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("photo.png");
        std::fs::write(&file, [1u8, 2, 3]).unwrap();
        let path = file.to_string_lossy().into_owned();
        let local = Some(Extension(ConnectInfo("127.0.0.1:4567".parse().unwrap())));
        let remote = Some(Extension(ConnectInfo("192.168.1.20:4567".parse().unwrap())));

        let response = stat(
            local,
            Json(LocalPathBody {
                path: path.clone(),
            }),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(value["kind"], "file");
        assert_eq!(value["name"], "photo.png");
        assert_eq!(value["size"], 3);
        assert_eq!(value["mime"], "image/png");

        let content_response = content(
            local,
            Query(LocalContentQuery {
                path: Some(path.clone()),
            }),
            HeaderMap::default(),
        )
        .await;
        assert_eq!(content_response.status(), StatusCode::OK);
        assert_eq!(
            content_response
                .headers()
                .get(axum::http::header::CONTENT_TYPE)
                .unwrap(),
            "image/png"
        );
        let bytes = axum::body::to_bytes(content_response.into_body(), usize::MAX)
            .await
            .unwrap();
        assert_eq!(&bytes[..], &[1, 2, 3]);

        let denied = content(
            remote,
            Query(LocalContentQuery {
                path: Some(path),
            }),
            HeaderMap::default(),
        )
        .await;
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    }
}
