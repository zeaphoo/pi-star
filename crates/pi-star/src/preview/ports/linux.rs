//! Linux TCP listener and process inspection through `/proc`.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;

use super::{PlatformProbe, RawListener, RawProcess};

pub(crate) struct Probe;

impl PlatformProbe for Probe {
    fn processes(&self) -> Vec<RawProcess> {
        let mut processes = Vec::new();
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return processes;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(pid) = name.to_str().and_then(|value| value.parse::<u32>().ok()) else {
                continue;
            };
            let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
                continue;
            };
            let Some(close) = stat.rfind(')') else {
                continue;
            };
            let open = stat.find('(').unwrap_or(0);
            let comm = stat.get(open + 1..close).unwrap_or("").to_string();
            let rest = stat.get(close + 1..).unwrap_or("").trim_start();
            let mut fields = rest.split_whitespace();
            let _state = fields.next();
            let ppid = fields.next().and_then(|value| value.parse::<u32>().ok());
            let cwd = std::fs::read_link(entry.path().join("cwd")).ok();
            processes.push(RawProcess {
                pid,
                ppid,
                name: comm,
                cwd,
            });
        }
        processes
    }

    fn listeners(&self, pids: &[u32]) -> Vec<RawListener> {
        if pids.is_empty() {
            return Vec::new();
        }
        let mut table: HashMap<u64, Vec<(IpAddr, u16)>> = HashMap::new();
        collect_tcp_table(Path::new("/proc/net/tcp"), false, &mut table);
        collect_tcp_table(Path::new("/proc/net/tcp6"), true, &mut table);
        if table.is_empty() {
            return Vec::new();
        }
        let mut listeners = Vec::new();
        let mut seen = HashSet::new();
        for &pid in pids {
            let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else {
                continue;
            };
            for fd in fds.flatten() {
                let Ok(target) = std::fs::read_link(fd.path()) else {
                    continue;
                };
                let Some(target) = target.to_str() else {
                    continue;
                };
                let Some(inode) = target
                    .strip_prefix("socket:[")
                    .and_then(|rest| rest.strip_suffix(']'))
                    .and_then(|value| value.parse::<u64>().ok())
                else {
                    continue;
                };
                if !seen.insert((pid, inode)) {
                    continue;
                }
                let Some(endpoints) = table.get(&inode) else {
                    continue;
                };
                for &(address, port) in endpoints {
                    listeners.push(RawListener { pid, address, port });
                }
            }
        }
        listeners
    }
}

fn collect_tcp_table(
    path: &Path,
    v6: bool,
    out: &mut HashMap<u64, Vec<(IpAddr, u16)>>,
) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    for line in text.lines().skip(1) {
        let columns: Vec<&str> = line.split_whitespace().collect();
        if columns.len() < 10 || columns[3] != "0A" {
            continue;
        }
        let Some((address_hex, port_hex)) = columns[1].split_once(':') else {
            continue;
        };
        let Ok(port) = u16::from_str_radix(port_hex, 16) else {
            continue;
        };
        let Some(address) = parse_proc_address(address_hex, v6) else {
            continue;
        };
        let Ok(inode) = columns[9].parse::<u64>() else {
            continue;
        };
        if inode == 0 {
            continue;
        }
        out.entry(inode).or_default().push((address, port));
    }
}

fn parse_proc_address(hex: &str, v6: bool) -> Option<IpAddr> {
    if !v6 {
        let raw = u32::from_str_radix(hex, 16).ok()?;
        let [a, b, c, d] = raw.to_le_bytes();
        return Some(IpAddr::V4(Ipv4Addr::new(a, b, c, d)));
    }
    if hex.len() != 32 {
        return None;
    }
    let mut bytes = [0u8; 16];
    for index in 0..4 {
        let chunk = u32::from_str_radix(&hex[index * 8..(index + 1) * 8], 16).ok()?;
        bytes[index * 4..(index + 1) * 4].copy_from_slice(&chunk.to_le_bytes());
    }
    Some(IpAddr::V6(Ipv6Addr::from(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_proc_ipv4_and_ipv6_addresses() {
        assert_eq!(
            parse_proc_address("0100007F", false),
            Some(IpAddr::V4(Ipv4Addr::LOCALHOST))
        );
        assert_eq!(
            parse_proc_address("00000000000000000000000001000000", true),
            Some(IpAddr::V6(Ipv6Addr::LOCALHOST))
        );
    }

    #[test]
    fn finds_a_listening_socket_of_the_current_process() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let listeners = Probe.listeners(&[std::process::id()]);
        assert!(
            listeners
                .iter()
                .any(|entry| entry.port == port && entry.pid == std::process::id()),
            "expected port {port} in {listeners:?}"
        );
    }
}
