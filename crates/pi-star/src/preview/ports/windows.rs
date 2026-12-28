//! Windows TCP listener discovery through the IP Helper API.
//!
//! Process tree parenting comes from Toolhelp. Windows does not expose another
//! process's working directory reliably without extra privileges, so the common
//! association layer uses the task/terminal seeds rather than probing arbitrary
//! `cwd`s; configured/associated process trees are still complete descendants.

use std::mem::{size_of, zeroed};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCP_STATE_LISTEN, MIB_TCP6ROW_OWNER_PID, MIB_TCP6TABLE_OWNER_PID,
    MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};

use super::{PlatformProbe, RawListener, RawProcess};

pub(crate) struct Probe;

impl PlatformProbe for Probe {
    fn processes(&self) -> Vec<RawProcess> {
        let mut processes = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
                return processes;
            }
            let mut entry: PROCESSENTRY32W = zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot, &mut entry) == 0 {
                CloseHandle(snapshot);
                return processes;
            }
            loop {
                let name = wide_name(&entry.szExeFile);
                processes.push(RawProcess {
                    pid: entry.th32ProcessID,
                    ppid: Some(entry.th32ParentProcessID),
                    name,
                    cwd: None,
                });
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
            CloseHandle(snapshot);
        }
        processes
    }

    fn listeners(&self, pids: &[u32]) -> Vec<RawListener> {
        if pids.is_empty() {
            return Vec::new();
        }
        let wanted: std::collections::HashSet<u32> = pids.iter().copied().collect();
        let mut listeners = read_tcp4();
        listeners.extend(read_tcp6());
        listeners.retain(|listener| wanted.contains(&listener.pid));
        listeners
    }
}

fn wide_name(buffer: &[u16]) -> String {
    let end = buffer
        .iter()
        .position(|value| *value == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}

fn read_tcp4() -> Vec<RawListener> {
    let mut listeners = Vec::new();
    let mut size: u32 = 0;
    unsafe {
        let _ = GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        );
        if size == 0 {
            return listeners;
        }
        let mut buffer = vec![0u8; size as usize];
        let result = GetExtendedTcpTable(
            buffer.as_mut_ptr().cast(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        );
        if result != 0 || buffer.len() < size_of::<MIB_TCPTABLE_OWNER_PID>() {
            return listeners;
        }
        let count = u32::from_ne_bytes(buffer[0..4].try_into().unwrap_or([0; 4])) as usize;
        let row_size = size_of::<MIB_TCPROW_OWNER_PID>();
        let base = size_of::<MIB_TCPTABLE_OWNER_PID>() - row_size;
        for index in 0..count {
            let offset = base + index * row_size;
            if offset + row_size > buffer.len() {
                break;
            }
            let row = std::ptr::read_unaligned(
                buffer.as_ptr().add(offset).cast::<MIB_TCPROW_OWNER_PID>(),
            );
            if row.dwState != MIB_TCP_STATE_LISTEN as u32 {
                continue;
            }
            let address = IpAddr::V4(Ipv4Addr::from(u32::from_be(row.dwLocalAddr)));
            let port = u16::from_be((row.dwLocalPort & 0xFFFF) as u16);
            listeners.push(RawListener {
                pid: row.dwOwningPid,
                address,
                port,
            });
        }
    }
    listeners
}

fn read_tcp6() -> Vec<RawListener> {
    let mut listeners = Vec::new();
    let mut size: u32 = 0;
    unsafe {
        let _ = GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut size,
            0,
            AF_INET6 as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        );
        if size == 0 {
            return listeners;
        }
        let mut buffer = vec![0u8; size as usize];
        let result = GetExtendedTcpTable(
            buffer.as_mut_ptr().cast(),
            &mut size,
            0,
            AF_INET6 as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        );
        if result != 0 || buffer.len() < size_of::<MIB_TCP6TABLE_OWNER_PID>() {
            return listeners;
        }
        let count = u32::from_ne_bytes(buffer[0..4].try_into().unwrap_or([0; 4])) as usize;
        let row_size = size_of::<MIB_TCP6ROW_OWNER_PID>();
        let base = size_of::<MIB_TCP6TABLE_OWNER_PID>() - row_size;
        for index in 0..count {
            let offset = base + index * row_size;
            if offset + row_size > buffer.len() {
                break;
            }
            let row = std::ptr::read_unaligned(
                buffer.as_ptr().add(offset).cast::<MIB_TCP6ROW_OWNER_PID>(),
            );
            if row.dwState != MIB_TCP_STATE_LISTEN as u32 {
                continue;
            }
            let address = IpAddr::V6(Ipv6Addr::from(row.ucLocalAddr));
            let port = u16::from_be((row.dwLocalPort & 0xFFFF) as u16);
            listeners.push(RawListener {
                pid: row.dwOwningPid,
                address,
                port,
            });
        }
    }
    listeners
}
