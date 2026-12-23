//! macOS TCP listener and process inspection through system tools (`ps`/`lsof`).
//!
//! The commands are bounded by a timeout and an output cap. Any failure or
//! missing tool degrades to an empty/partial result so preview discovery keeps
//! working through the text URL rule.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use super::{PlatformProbe, RawListener, RawProcess};

const COMMAND_TIMEOUT: Duration = Duration::from_secs(2);
const OUTPUT_CAP: usize = 512 * 1024;

pub(crate) struct Probe;

impl PlatformProbe for Probe {
    fn processes(&self) -> Vec<RawProcess> {
        let Some(ps) = run_bounded("ps", &["-axo", "pid=,ppid=,comm="]) else {
            return Vec::new();
        };
        let cwds = cwd_map();
        let mut processes = Vec::new();
        for line in ps.lines() {
            let mut parts = line.split_whitespace();
            let Some(pid) = parts.next().and_then(|value| value.parse::<u32>().ok()) else {
                continue;
            };
            let ppid = parts.next().and_then(|value| value.parse::<u32>().ok());
            let name = parts.collect::<Vec<_>>().join(" ");
            processes.push(RawProcess {
                pid,
                ppid,
                name,
                cwd: cwds.get(&pid).cloned(),
            });
        }
        processes
    }

    fn listeners(&self, pids: &[u32]) -> Vec<RawListener> {
        if pids.is_empty() {
            return Vec::new();
        }
        let wanted: HashSet<u32> = pids.iter().copied().collect();
        let Some(output) = run_bounded("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]) else {
            return Vec::new();
        };
        let mut current_pid: Option<u32> = None;
        let mut listeners = Vec::new();
        for line in output.lines() {
            if let Some(rest) = line.strip_prefix('p') {
                current_pid = rest.parse::<u32>().ok();
            } else if let Some(rest) = line.strip_prefix('n') {
                let Some(pid) = current_pid else { continue };
                if !wanted.contains(&pid) {
                    continue;
                }
                if let Some((address, port)) = parse_lsof_address(rest) {
                    listeners.push(RawListener { pid, address, port });
                }
            }
        }
        listeners
    }
}

fn cwd_map() -> HashMap<u32, PathBuf> {
    let Some(output) = run_bounded("lsof", &["-a", "-d", "cwd", "-Fn"]) else {
        return HashMap::new();
    };
    let mut map = HashMap::new();
    let mut current_pid: Option<u32> = None;
    for line in output.lines() {
        if let Some(rest) = line.strip_prefix('p') {
            current_pid = rest.parse::<u32>().ok();
        } else if let Some(rest) = line.strip_prefix('n') {
            if let Some(pid) = current_pid {
                map.entry(pid).or_insert_with(|| PathBuf::from(rest));
            }
        }
    }
    map
}

fn parse_lsof_address(value: &str) -> Option<(IpAddr, u16)> {
    let (host, port) = value.rsplit_once(':')?;
    let port = port.parse::<u16>().ok()?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let address = match host {
        "*" => IpAddr::V6(Ipv6Addr::UNSPECIFIED),
        "localhost" => IpAddr::V4(Ipv4Addr::LOCALHOST),
        _ => host.parse::<IpAddr>().ok()?,
    };
    Some((address, port))
}

fn run_bounded(program: &str, args: &[&str]) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut stored = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let Ok(count) = stdout.read(&mut chunk) else {
                break;
            };
            if count == 0 {
                break;
            }
            if stored.len() < OUTPUT_CAP {
                let room = OUTPUT_CAP - stored.len();
                stored.extend_from_slice(&chunk[..count.min(room)]);
            }
            // Keep draining after the cap so the child cannot block on a full pipe.
        }
        stored
    });
    let deadline = Instant::now() + COMMAND_TIMEOUT;
    let mut status = None;
    loop {
        match child.try_wait() {
            Ok(Some(value)) => {
                status = Some(value);
                break;
            }
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => break,
        }
    }
    if status.is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let bytes = reader.join().ok()?;
    status?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lsof_listener_addresses() {
        assert_eq!(
            parse_lsof_address("127.0.0.1:5173"),
            Some((IpAddr::V4(Ipv4Addr::LOCALHOST), 5173))
        );
        assert_eq!(
            parse_lsof_address("[::1]:3000"),
            Some((IpAddr::V6(Ipv6Addr::LOCALHOST), 3000))
        );
        assert_eq!(
            parse_lsof_address("*:8080"),
            Some((IpAddr::V6(Ipv6Addr::UNSPECIFIED), 8080))
        );
        assert_eq!(parse_lsof_address("not-an-address"), None);
    }
}
