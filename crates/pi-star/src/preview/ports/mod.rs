//! Project-scoped process port discovery for Web preview candidates.
//!
//! The text rule in the frontend only finds URLs an app happened to print.
//! This module finds the TCP listeners owned by processes associated with the
//! current project, normalizes their bind addresses, and keeps only the ones
//! that answer as HTTP. Nothing here registers a preview target, starts a
//! proxy, or mutates a process; the result is a read-only list of candidates.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde::Serialize;

use super::{PreviewRegistry, Reach, now_ms};
use crate::state::AppState;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
mod fallback;

const CACHE_TTL: Duration = Duration::from_secs(2);
const CACHE_PRUNE_AGE: Duration = Duration::from_secs(30);
const HTTP_TIMEOUT: Duration = Duration::from_millis(700);
const HTTP_BUDGET: Duration = Duration::from_secs(2);
const HTTP_CONCURRENCY: usize = 8;
const MAX_CANDIDATES: usize = 64;
const MAX_PRE_CANDIDATES: usize = 128;
const MAX_PROCESSES: usize = 4096;
const MAX_PROCESS_DEPTH: usize = 64;

/// One HTTP preview candidate discovered from a project process.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortCandidate {
    pub url: String,
    pub host: String,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortScan {
    pub candidates: Vec<PortCandidate>,
    pub truncated: bool,
    pub scanned_at: i64,
}

/// Raw platform process metadata. `cwd` is filled only where the platform can
/// read it safely; Windows uses known task/terminal process trees instead.
#[derive(Debug, Clone)]
pub(crate) struct RawProcess {
    pub pid: u32,
    pub ppid: Option<u32>,
    pub name: String,
    pub cwd: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawListener {
    pub pid: u32,
    pub address: IpAddr,
    pub port: u16,
}

/// Platform-specific process/listener readers. Implementations must never
/// block indefinitely, and must return an empty/partial list on failure.
pub(crate) trait PlatformProbe: Send + Sync {
    fn processes(&self) -> Vec<RawProcess>;
    fn listeners(&self, pids: &[u32]) -> Vec<RawListener>;
}

fn system_probe() -> Arc<dyn PlatformProbe> {
    #[cfg(target_os = "linux")]
    {
        Arc::new(linux::Probe)
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(macos::Probe)
    }
    #[cfg(target_os = "windows")]
    {
        Arc::new(windows::Probe)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        Arc::new(fallback::Probe)
    }
}

#[derive(Debug, Clone)]
struct PreCandidate {
    url: String,
    host: String,
    port: u16,
    process_name: Option<String>,
}

struct CacheEntry {
    at: Instant,
    scan: PortScan,
}

/// Server-owned per-project scan cache and single-flight coordinator.
pub struct PortDiscovery {
    cache: Mutex<HashMap<PathBuf, CacheEntry>>,
    locks: Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>,
    ttl: Duration,
}

impl Default for PortDiscovery {
    fn default() -> Self {
        Self::new()
    }
}

impl PortDiscovery {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(HashMap::new()),
            locks: Mutex::new(HashMap::new()),
            ttl: CACHE_TTL,
        }
    }

    #[cfg(test)]
    fn with_ttl(ttl: Duration) -> Self {
        Self {
            cache: Mutex::new(HashMap::new()),
            locks: Mutex::new(HashMap::new()),
            ttl,
        }
    }

    fn cached(&self, root: &Path) -> Option<PortScan> {
        let now = Instant::now();
        let mut cache = self.cache.lock();
        match cache.get(root) {
            Some(entry) if now.duration_since(entry.at) < self.ttl => Some(entry.scan.clone()),
            Some(_) => {
                cache.remove(root);
                None
            }
            None => None,
        }
    }

    fn prune(&self, root: &Path) {
        let now = Instant::now();
        self.cache.lock().retain(|key, entry| {
            key == root || now.duration_since(entry.at) < CACHE_PRUNE_AGE
        });
        self.locks
            .lock()
            .retain(|key, lock| key == root || Arc::strong_count(lock) > 1);
    }

    /// Discover HTTP listeners for `root`, reusing a short-lived result and
    /// serializing concurrent scans for the same project.
    pub async fn scan(self: &Arc<Self>, state: &Arc<AppState>, root: &Path) -> PortScan {
        let key = root.to_path_buf();
        let state_for_scan = Arc::clone(state);
        let key_for_scan = key.clone();
        self.cached_or_scan(&key, move || async move {
            let seeds_state = state_for_scan.clone();
            let seeds_key = key_for_scan.clone();
            let seeds = tokio::task::spawn_blocking(move || {
                project_process_seeds(&seeds_state, &seeds_key)
            })
            .await
            .unwrap_or_default();
            let probe = system_probe();
            discover_with(
                &key_for_scan,
                seeds,
                std::process::id(),
                state_for_scan.server_port(),
                probe,
                &state_for_scan.previews,
            )
            .await
        })
        .await
    }

    async fn cached_or_scan<F, Fut>(&self, key: &Path, scan: F) -> PortScan
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = PortScan>,
    {
        if let Some(scan) = self.cached(key) {
            return scan;
        }
        let lock = {
            let mut locks = self.locks.lock();
            locks
                .entry(key.to_path_buf())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let _guard = lock.lock().await;
        if let Some(scan) = self.cached(key) {
            return scan;
        }
        let scan = scan().await;
        self.cache.lock().insert(
            key.to_path_buf(),
            CacheEntry {
                at: Instant::now(),
                scan: scan.clone(),
            },
        );
        self.prune(key);
        scan
    }
}

/// Task runs and terminal PTYs already known to belong to this project.
fn project_process_seeds(state: &AppState, root: &Path) -> Vec<u32> {
    let mut seeds = Vec::new();
    for run in pi_star_core::tasks::runner().runs_for(Some(root), 0) {
        if run.running && run.pid > 0 {
            seeds.push(run.pid);
        }
    }
    for terminal in state.terminals.processes() {
        if terminal.exited {
            continue;
        }
        let Some(pid) = terminal.pid else { continue };
        if path_within_root(Path::new(&terminal.initial_cwd), root)
            || path_within_root(Path::new(&terminal.current_cwd), root)
        {
            seeds.push(pid);
        }
    }
    seeds.sort_unstable();
    seeds.dedup();
    seeds
}

fn path_within_root(path: &Path, root: &Path) -> bool {
    if path.as_os_str().is_empty() {
        return false;
    }
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    resolved == root || resolved.starts_with(root)
}

fn is_pi_star_process(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "pi-star" | "pi-star.exe" | "pistarapp" | "pistarapp.exe"
    )
}

fn clean_process_name(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim_matches('\0');
    base.chars()
        .filter(|ch| !ch.is_control())
        .take(64)
        .collect()
}

fn normalize_bind_address(address: IpAddr) -> Vec<String> {
    match address {
        IpAddr::V4(ip) => {
            if ip.is_unspecified() {
                vec!["127.0.0.1".to_string()]
            } else if ip.is_loopback() || ip.is_private() {
                vec![ip.to_string()]
            } else {
                Vec::new()
            }
        }
        IpAddr::V6(ip) => {
            if ip.is_unspecified() {
                // A wildcard IPv6 socket may be dual-stack or IPv6-only; try
                // loopback v6 first and IPv4 loopback as the fallback. HTTP
                // probing and port-level dedupe leave the reachable one.
                vec!["[::1]".to_string(), "127.0.0.1".to_string()]
            } else if ip.is_loopback() || ip.is_unique_local() {
                vec![format!("[{ip}]")]
            } else {
                Vec::new()
            }
        }
    }
}

fn host_priority(host: &str) -> u8 {
    match host {
        "127.0.0.1" => 0,
        "[::1]" => 1,
        _ if host.starts_with("127.") => 2,
        _ => 3,
    }
}

fn associated_processes(
    probe: &dyn PlatformProbe,
    root: &Path,
    seeds: &[u32],
    exclude_pid: u32,
) -> (HashSet<u32>, HashMap<u32, String>, bool) {
    let processes = probe.processes();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut names: HashMap<u32, String> = HashMap::new();
    for process in &processes {
        let name = clean_process_name(&process.name);
        if !name.is_empty() {
            names.insert(process.pid, name);
        }
        if let Some(parent) = process.ppid
            && parent != 0
            && parent != process.pid
        {
            children.entry(parent).or_default().push(process.pid);
        }
    }

    let mut associated = HashSet::new();
    let mut queue: VecDeque<(u32, usize)> = VecDeque::new();
    let mut truncated = false;

    let mut add = |pid: u32| {
        if pid == 0 || pid == exclude_pid || associated.len() >= MAX_PROCESSES {
            return;
        }
        if associated.insert(pid) {
            queue.push_back((pid, 0));
        }
    };
    for &seed in seeds {
        add(seed);
    }
    for process in &processes {
        if process.pid == exclude_pid {
            continue;
        }
        if process
            .cwd
            .as_deref()
            .is_some_and(|cwd| path_within_root(cwd, root))
        {
            add(process.pid);
        }
    }

    while let Some((pid, depth)) = queue.pop_front() {
        let Some(kids) = children.get(&pid) else {
            continue;
        };
        if depth >= MAX_PROCESS_DEPTH {
            if !kids.is_empty() {
                truncated = true;
            }
            continue;
        }
        for &kid in kids {
            if kid == exclude_pid {
                continue;
            }
            if associated.len() >= MAX_PROCESSES {
                truncated = true;
                break;
            }
            if associated.insert(kid) {
                queue.push_back((kid, depth + 1));
            }
        }
    }
    (associated, names, truncated)
}

fn collect_pre_candidates(
    probe: &dyn PlatformProbe,
    root: &Path,
    seeds: Vec<u32>,
    exclude_pid: u32,
    exclude_port: u16,
) -> (Vec<PreCandidate>, bool) {
    let (associated, names, mut truncated) =
        associated_processes(probe, root, &seeds, exclude_pid);
    if associated.is_empty() {
        return (Vec::new(), truncated);
    }
    let pids: Vec<u32> = associated.iter().copied().collect();
    let listeners = probe.listeners(&pids);
    let mut pre = Vec::new();
    let mut seen = HashSet::new();
    for listener in listeners {
        if listener.pid == exclude_pid
            || !associated.contains(&listener.pid)
            || listener.port == 0
            || listener.port == exclude_port
        {
            continue;
        }
        let process_name = names
            .get(&listener.pid)
            .cloned()
            .filter(|name| !name.is_empty());
        if process_name
            .as_deref()
            .is_some_and(is_pi_star_process)
        {
            continue;
        }
        for host in normalize_bind_address(listener.address) {
            let url = format!("http://{host}:{}", listener.port);
            if !seen.insert(url.clone()) {
                continue;
            }
            pre.push(PreCandidate {
                url,
                host,
                port: listener.port,
                process_name: process_name.clone(),
            });
        }
    }
    pre.sort_by(|a, b| {
        a.port
            .cmp(&b.port)
            .then_with(|| a.host.cmp(&b.host))
    });
    if pre.len() > MAX_PRE_CANDIDATES {
        pre.truncate(MAX_PRE_CANDIDATES);
        truncated = true;
    }
    (pre, truncated)
}

async fn probe_and_finish(
    previews: &PreviewRegistry,
    pre: Vec<PreCandidate>,
    truncated: bool,
) -> (Vec<PortCandidate>, bool) {
    let completed = Arc::new(Mutex::new(Vec::<PortCandidate>::new()));
    let work = futures_util::stream::iter(pre)
        .for_each_concurrent(HTTP_CONCURRENCY, |candidate| {
            let completed = Arc::clone(&completed);
            async move {
                let probe = previews
                    .probe_with_timeout(&candidate.url, HTTP_TIMEOUT)
                    .await;
                if probe.reach != Reach::Ready {
                    return;
                }
                completed.lock().push(PortCandidate {
                    url: candidate.url,
                    host: candidate.host,
                    port: candidate.port,
                    process_name: candidate.process_name,
                    status: probe.status,
                    title: probe.title,
                });
            }
        });
    let mut truncated = truncated;
    if tokio::time::timeout(HTTP_BUDGET, work).await.is_err() {
        truncated = true;
    }
    let mut results = completed.lock().clone();
    results.sort_by(|a, b| {
        host_priority(&a.host)
            .cmp(&host_priority(&b.host))
            .then_with(|| a.port.cmp(&b.port))
            .then_with(|| a.host.cmp(&b.host))
    });
    let mut by_port: BTreeMap<u16, PortCandidate> = BTreeMap::new();
    for candidate in results {
        by_port.entry(candidate.port).or_insert(candidate);
    }
    let mut candidates: Vec<PortCandidate> = by_port.into_values().collect();
    if candidates.len() > MAX_CANDIDATES {
        candidates.truncate(MAX_CANDIDATES);
        truncated = true;
    }
    candidates.sort_by_key(|candidate| candidate.port);
    (candidates, truncated)
}

/// Shared implementation used by the route cache and by tests with a fake
/// platform probe and real local HTTP servers.
pub(crate) async fn discover_with(
    root: &Path,
    seeds: Vec<u32>,
    exclude_pid: u32,
    exclude_port: u16,
    probe: Arc<dyn PlatformProbe>,
    previews: &PreviewRegistry,
) -> PortScan {
    let root = root.to_path_buf();
    let pre = match tokio::task::spawn_blocking(move || {
        collect_pre_candidates(&*probe, &root, seeds, exclude_pid, exclude_port)
    })
    .await
    {
        Ok((pre, truncated)) => (pre, truncated),
        Err(_) => (Vec::new(), false),
    };
    let (candidates, truncated) = probe_and_finish(previews, pre.0, pre.1).await;
    PortScan {
        candidates,
        truncated,
        scanned_at: now_ms(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    struct FakeProbe {
        processes: Vec<RawProcess>,
        listeners: Vec<RawListener>,
    }

    impl PlatformProbe for FakeProbe {
        fn processes(&self) -> Vec<RawProcess> {
            self.processes.clone()
        }
        fn listeners(&self, pids: &[u32]) -> Vec<RawListener> {
            let wanted: HashSet<u32> = pids.iter().copied().collect();
            self.listeners
                .iter()
                .filter(|listener| wanted.contains(&listener.pid))
                .cloned()
                .collect()
        }
    }

    fn previews() -> PreviewRegistry {
        PreviewRegistry::new("127.0.0.1", None, "test-token".to_string())
    }

    async fn http_server(body: &'static str, status: u16) -> (u16, tokio::task::JoinHandle<()>) {
        use axum::routing::get;
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = axum::Router::new().route(
            "/",
            get(move || async move {
                (
                    axum::http::StatusCode::from_u16(status).unwrap(),
                    [("content-type", "text/html")],
                    body,
                )
            }),
        );
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (port, task)
    }

    #[tokio::test]
    async fn discovers_http_listener_of_project_task_and_excludes_non_http() {
        let root = tempfile::tempdir().unwrap();
        let (http_port, http_task) = http_server("<title>Project App</title>", 200).await;
        let raw = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let raw_port = raw.local_addr().unwrap().port();
        let raw_task = tokio::spawn(async move {
            loop {
                let Ok((socket, _)) = raw.accept().await else {
                    break;
                };
                // A non-HTTP listener that accepts and closes without a response.
                drop(socket);
            }
        });
        let probe = Arc::new(FakeProbe {
            processes: vec![
                RawProcess {
                    pid: 100,
                    ppid: Some(1),
                    name: "/usr/bin/node".to_string(),
                    cwd: Some(root.path().to_path_buf()),
                },
                RawProcess {
                    pid: 200,
                    ppid: Some(1),
                    name: "unrelated".to_string(),
                    cwd: Some(std::env::temp_dir()),
                },
            ],
            listeners: vec![
                RawListener {
                    pid: 100,
                    address: IpAddr::V4(Ipv4Addr::UNSPECIFIED),
                    port: http_port,
                },
                RawListener {
                    pid: 100,
                    address: IpAddr::V4(Ipv4Addr::LOCALHOST),
                    port: raw_port,
                },
                RawListener {
                    pid: 200,
                    address: IpAddr::V4(Ipv4Addr::LOCALHOST),
                    port: raw_port,
                },
            ],
        });
        // The task is a seed; the unrelated process is not associated.
        let scan = discover_with(
            root.path(),
            vec![100],
            // Exclude a different pid than the fake task.
            999_999,
            0,
            probe,
            &previews(),
        )
        .await;
        let urls: Vec<_> = scan
            .candidates
            .iter()
            .map(|candidate| candidate.url.as_str())
            .collect();
        assert_eq!(urls, vec![format!("http://127.0.0.1:{http_port}")]);
        assert_eq!(
            scan.candidates[0].process_name.as_deref(),
            Some("node")
        );
        assert_eq!(scan.candidates[0].status, Some(200));
        assert_eq!(scan.candidates[0].title.as_deref(), Some("Project App"));
        http_task.abort();
        raw_task.abort();
    }

    #[tokio::test]
    async fn non_html_http_status_is_still_a_candidate_and_server_port_is_excluded() {
        let root = tempfile::tempdir().unwrap();
        let (port, task) = http_server("not html", 404).await;
        let probe = Arc::new(FakeProbe {
            processes: vec![RawProcess {
                pid: 10,
                ppid: None,
                name: "server".to_string(),
                cwd: None,
            }],
            listeners: vec![RawListener {
                pid: 10,
                address: IpAddr::V4(Ipv4Addr::LOCALHOST),
                port,
            }],
        });
        let scan = discover_with(
            root.path(),
            vec![10],
            999_999,
            0,
            probe.clone(),
            &previews(),
        )
        .await;
        assert_eq!(scan.candidates.len(), 1);
        assert_eq!(scan.candidates[0].status, Some(404));

        let excluded = discover_with(
            root.path(),
            vec![10],
            999_999,
            port,
            probe,
            &previews(),
        )
        .await;
        assert!(excluded.candidates.is_empty());
        task.abort();
    }

    #[tokio::test]
    async fn excludes_own_pid_and_unrelated_processes() {
        let root = tempfile::tempdir().unwrap();
        let (port, task) = http_server("ok", 200).await;
        let probe = Arc::new(FakeProbe {
            processes: vec![
                RawProcess {
                    pid: 11,
                    ppid: None,
                    name: "mine".to_string(),
                    cwd: None,
                },
                RawProcess {
                    pid: 22,
                    ppid: None,
                    name: "other".to_string(),
                    cwd: None,
                },
            ],
            listeners: vec![RawListener {
                pid: 11,
                address: IpAddr::V4(Ipv4Addr::LOCALHOST),
                port,
            }],
        });
        // The associated process is the server's own pid: always excluded.
        let own = discover_with(
            root.path(),
            vec![11],
            11,
            0,
            probe.clone(),
            &previews(),
        )
        .await;
        assert!(own.candidates.is_empty());

        // Only associated pids are considered; process 22 is not a seed or in
        // the project cwd, so it cannot contribute candidates either.
        let unrelated = discover_with(
            root.path(),
            vec![11],
            999_999,
            0,
            probe,
            &previews(),
        )
        .await;
        assert_eq!(unrelated.candidates.len(), 1);
        task.abort();
    }

    #[tokio::test]
    async fn cache_reuses_results_and_single_flights_concurrent_scans() {
        let discovery = Arc::new(PortDiscovery::with_ttl(Duration::from_millis(80)));
        let key = PathBuf::from("/tmp/pi-star-port-cache-test");
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let make_closure = || {
            let calls = Arc::clone(&calls);
            move || {
                let calls = Arc::clone(&calls);
                async move {
                    calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    PortScan {
                        candidates: Vec::new(),
                        truncated: false,
                        scanned_at: 1,
                    }
                }
            }
        };
        let (first, second) = tokio::join!(
            discovery.cached_or_scan(&key, make_closure()),
            discovery.cached_or_scan(&key, make_closure()),
        );
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(first.scanned_at, 1);
        assert_eq!(second.scanned_at, 1);

        // After the TTL the next call scans again.
        tokio::time::sleep(Duration::from_millis(100)).await;
        let third = discovery.cached_or_scan(&key, make_closure()).await;
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert_eq!(third.scanned_at, 1);
    }

    #[tokio::test]
    async fn excludes_other_pi_star_processes() {
        let root = tempfile::tempdir().unwrap();
        let (port, task) = http_server("ok", 200).await;
        let probe = Arc::new(FakeProbe {
            processes: vec![RawProcess {
                pid: 33,
                ppid: None,
                name: "/usr/bin/pi-star".to_string(),
                cwd: Some(root.path().to_path_buf()),
            }],
            listeners: vec![RawListener {
                pid: 33,
                address: IpAddr::V4(Ipv4Addr::LOCALHOST),
                port,
            }],
        });
        let scan = discover_with(root.path(), vec![33], 999_999, 0, probe, &previews()).await;
        assert!(scan.candidates.is_empty());
        task.abort();
    }

    #[test]
    fn address_normalization_and_dedupe_rules() {
        assert_eq!(
            normalize_bind_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED)),
            vec!["127.0.0.1".to_string()]
        );
        assert_eq!(
            normalize_bind_address(IpAddr::V6(Ipv6Addr::UNSPECIFIED)),
            vec!["[::1]".to_string(), "127.0.0.1".to_string()]
        );
        assert!(normalize_bind_address(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))).is_empty());
        assert_eq!(
            normalize_bind_address(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5))),
            vec!["192.168.1.5".to_string()]
        );
    }

    #[test]
    fn process_tree_includes_descendants_but_not_other_roots() {
        let root = tempfile::tempdir().unwrap();
        let probe = FakeProbe {
            processes: vec![
                RawProcess {
                    pid: 1,
                    ppid: None,
                    name: "init".into(),
                    cwd: None,
                },
                RawProcess {
                    pid: 10,
                    ppid: Some(1),
                    name: "shell".into(),
                    cwd: Some(root.path().to_path_buf()),
                },
                RawProcess {
                    pid: 11,
                    ppid: Some(10),
                    name: "node".into(),
                    cwd: None,
                },
                RawProcess {
                    pid: 20,
                    ppid: Some(1),
                    name: "other".into(),
                    cwd: None,
                },
            ],
            listeners: vec![],
        };
        let (associated, names, _) = associated_processes(&probe, root.path(), &[10], 999);
        assert!(associated.contains(&10));
        assert!(associated.contains(&11));
        assert!(!associated.contains(&20));
        assert_eq!(names.get(&11).map(String::as_str), Some("node"));
    }

    #[test]
    fn process_table_trait_is_object_safe_for_tests() {
        let probe: Arc<dyn PlatformProbe> = Arc::new(FakeProbe {
            processes: Vec::new(),
            listeners: Vec::new(),
        });
        assert!(probe.processes().is_empty());
    }
}
