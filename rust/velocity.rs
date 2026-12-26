mod network;
use crate::{
    App,
    transaction::{self, Batch, text},
    util,
};
use anyhow::{Context, Result, bail, ensure};
pub use network::can_link_backend;
pub(crate) use network::{change, decorate, linked, member, validate_start};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    net::{SocketAddr, TcpListener},
    path::Path,
};
use toml_edit::{DocumentMut, Item, Table, value};
use uuid::Uuid;

pub fn version_key(s: &str) -> Option<(bool, [u32; 3])> {
    let stable = !s.ends_with("-SNAPSHOT");
    let mut parts = s.trim_end_matches("-SNAPSHOT").split('.');
    let mut key = [0; 3];
    for n in &mut key {
        let part = parts.next()?;
        if part.len() > 3 || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *n = part.parse().ok()?;
    }
    (parts.next().is_none() && key >= [3, 4, 0] && s.matches("-SNAPSHOT").count() <= 1)
        .then_some((stable, key))
}

fn parse(s: &str) -> Result<DocumentMut> {
    ensure!(s.len() <= 128 * 1024, "Velocity configuration is too large");
    s.parse()
        .map_err(|_| anyhow::anyhow!("Check the syntax of velocity.toml"))
}
fn bind(doc: &DocumentMut) -> Result<SocketAddr> {
    let addr: SocketAddr = doc
        .get("bind")
        .and_then(Item::as_str)
        .context("Missing Velocity bind")?
        .parse()
        .context("Expected an IP address and port for Velocity")?;
    ensure!(addr.port() >= 1024, "Invalid Velocity port");
    Ok(addr)
}
pub fn connection(root: &Path) -> Result<(u16, u64)> {
    let doc = parse(&text(root, "velocity.toml")?)?;
    Ok((
        bind(&doc)?.port(),
        doc.get("show-max-players")
            .and_then(Item::as_integer)
            .filter(|n| *n > 0)
            .unwrap_or(500) as u64,
    ))
}
pub fn available(app: &App, first: u16) -> Result<u16> {
    let mut used = std::collections::HashSet::new();
    for s in app.servers()? {
        let Some(p) = s["serverPath"]
            .as_str()
            .map(Path::new)
            .filter(|p| p.is_dir())
        else {
            continue;
        };
        if s["framework"] == "Velocity" {
            used.insert(connection(p)?.0);
        } else {
            used.insert(
                network::property(&text(p, "server.properties")?, "server-port")?
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(25565),
            );
        }
    }
    (first..first + 100)
        .find(|p| {
            !used.contains(p)
                && !crate::ngrok::reserved(app, "", *p)
                && TcpListener::bind(("127.0.0.1", *p)).is_ok()
        })
        .context("No free local port")
}
pub fn initialize(root: &Path, jar: &Path, port: u16) -> Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(jar)?)?;
    let mut template = String::new();
    zip.by_name("default-velocity.toml")?
        .take(131073)
        .read_to_string(&mut template)?;
    let mut doc = parse(&template)?;
    ensure!(
        doc.contains_key("servers") && doc.contains_key("forced-hosts") && doc.contains_key("bind"),
        "Unsupported Velocity template"
    );
    doc["bind"] = value(format!("127.0.0.1:{port}"));
    doc["player-info-forwarding-mode"] = value("MODERN");
    doc["forwarding-secret-file"] = value("forwarding.secret");
    doc["online-mode"] = value(true);
    doc["servers"] = Item::Table(Table::new());
    doc["servers"]["try"] = value(toml_edit::Array::new());
    doc["forced-hosts"] = Item::Table(Table::new());
    fs::write(root.join("velocity.toml"), doc.to_string())?;
    let secret = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    std::io::Write::write_all(
        &mut opts.open(root.join("forwarding.secret"))?,
        secret.as_bytes(),
    )?;
    Ok(())
}
pub fn args(mb: u64, jar: &str) -> Vec<String> {
    vec![
        format!("-Xms{mb}M"),
        format!("-Xmx{mb}M"),
        "-XX:+UseG1GC".into(),
        "-XX:+ParallelRefProcEnabled".into(),
        "-jar".into(),
        jar.into(),
    ]
}
pub fn script(mb: u64) -> String {
    format!(
        "@echo off\r\njava {}\r\npause\r\n",
        args(mb, "velocity.jar").join(" ")
    )
}

fn editable(section: &str, k: &str, connected: bool) -> bool {
    match section {
        "" => {
            matches!(
                k,
                "bind"
                    | "motd"
                    | "show-max-players"
                    | "force-key-authentication"
                    | "prevent-client-proxy-connections"
                    | "announce-forge"
                    | "kick-existing-players"
                    | "sample-players-in-ping"
                    | "enable-player-address-logging"
                    | "ping-passthrough"
            ) || k == "online-mode" && !connected
        }
        "advanced" => matches!(
            k,
            "compression-threshold"
                | "compression-level"
                | "login-ratelimit"
                | "connection-timeout"
                | "read-timeout"
                | "haproxy-protocol"
                | "tcp-fast-open"
                | "bungee-plugin-message-channel"
                | "show-ping-requests"
                | "failover-on-unexpected-server-disconnect"
                | "announce-proxy-commands"
                | "log-command-executions"
                | "log-player-connections"
                | "accepts-transfers"
                | "enable-reuse-port"
                | "command-rate-limit"
                | "forward-commands-if-rate-limited"
                | "kick-after-rate-limited-commands"
                | "tab-complete-rate-limit"
                | "kick-after-rate-limited-tab-completes"
        ),
        "query" => matches!(k, "enabled" | "port" | "map" | "show-plugins"),
        "ping-passthrough" => matches!(
            k,
            "version" | "players" | "description" | "favicon" | "modinfo"
        ),
        "packet-limiter" => matches!(
            k,
            "interval"
                | "packets-per-second"
                | "bytes-per-second"
                | "decompressed-bytes-per-second"
        ),
        _ => false,
    }
}
pub fn properties(app: &App, id: &str, root: &Path, edits: Option<&Value>) -> Result<Value> {
    let _lock = app.network.lock().unwrap();
    let connected = member(app, id)?;
    let src = text(root, "velocity.toml")?;
    let mut doc = parse(&src)?;
    let old = bind(&doc)?;
    let rev = hex::encode(Sha256::digest(src.as_bytes()));
    let mut lines = vec![json!({"comment":"velocity.toml","key":"revision","value":rev})];
    let mut fields = vec![];
    for (name, item) in doc.iter() {
        if let Some(t) = item.as_table() {
            for (k, v) in t.iter() {
                fields.push((name, k, v))
            }
        } else {
            fields.push(("", name, item))
        }
    }
    for (section, k, v) in fields {
        if !editable(section, k, connected) || k.contains('.') {
            continue;
        }
        let key = if section.is_empty() {
            k.into()
        } else {
            format!("{section}.{k}")
        };
        let val = if let Some(s) = v.as_str() {
            s.to_owned()
        } else if v.is_bool() || v.is_integer() {
            v.to_string()
                .split('#')
                .next()
                .unwrap_or("")
                .trim()
                .to_owned()
        } else {
            continue;
        };
        lines.push(json!({"key":key,"value":val}));
    }
    if let Some(edits) = edits {
        let _guard = transaction::offline(app, id)?;
        let changes = edits.as_array().context("Invalid settings")?;
        ensure!(
            changes.first() == lines.first(),
            "velocity.toml changed. Reload before saving."
        );
        ensure!(changes.len() <= 257, "Too many Velocity settings");
        let mut seen = std::collections::HashSet::new();
        for edit in changes.iter().skip(1) {
            let key = edit["key"].as_str().context("Missing setting")?;
            ensure!(seen.insert(key), "Duplicate Velocity setting");
            let before = lines
                .iter()
                .skip(1)
                .find(|v| v["key"] == key)
                .context("Managed setting")?;
            let s = edit["value"].as_str().context("Invalid value")?;
            if before["value"] == s {
                continue;
            }
            ensure!(
                !s.chars().any(char::is_control) && s.len() <= 4096,
                "Invalid {key}"
            );
            let entry = if let Some((section, k)) = key.split_once('.') {
                &mut doc[section][k]
            } else {
                &mut doc[key]
            };
            let old_value = entry.as_value_mut().context("Invalid TOML value")?;
            let mut next = if old_value.is_bool() {
                toml_edit::Value::from(s.parse::<bool>()?)
            } else if old_value.is_integer() {
                let n = s.parse::<i32>()?;
                match key {
                    "show-max-players" | "packet-limiter.interval" => {
                        ensure!(n > 0, "Invalid {key}")
                    }
                    key if key.ends_with("timeout")
                        || key.ends_with("ratelimit")
                        || key.ends_with("rate-limit") =>
                    {
                        ensure!(n >= 0, "Invalid {key}")
                    }
                    "query.port" => ensure!((1024..=65535).contains(&n), "Invalid query port"),
                    "advanced.compression-level" => {
                        ensure!((-1..=9).contains(&n), "Invalid compression level")
                    }
                    _ => ensure!(n >= -1, "Invalid {key}"),
                }
                toml_edit::Value::from(n as i64)
            } else {
                if key == "ping-passthrough" {
                    ensure!(
                        matches!(
                            s.to_ascii_lowercase().as_str(),
                            "disabled" | "mods" | "description" | "all"
                        ),
                        "Invalid ping-passthrough mode"
                    );
                }
                toml_edit::Value::from(s)
            };
            *next.decor_mut() = old_value.decor().clone();
            *old_value = next;
        }
        let addr = bind(&doc)?;
        if old != addr {
            ensure!(
                !network::reserved(app, addr.port())?
                    && !crate::ngrok::reserved(app, id, addr.port())
                    && TcpListener::bind(addr).is_ok(),
                "Velocity port is reserved or unavailable"
            );
        }
        let mut batch = Batch::new(transaction::marker(root)?)?;
        batch.put(util::safe_path(root, "velocity.toml")?, doc.to_string())?;
        ensure!(
            text(root, "velocity.toml")? == src,
            "Settings changed during save"
        );
        batch.commit(|| Ok(()))?;
        return Ok(json!({"success":true}));
    }
    Ok(Value::Array(lines))
}
pub fn tunnel_port(app: &App, id: &str, default: u16) -> Result<u16> {
    if linked(app, id)? {
        bail!("Share the Velocity proxy, not a linked server")
    }
    let port = if app.server(id)?["framework"] == "Velocity" {
        connection(&app.server_path(id)?)?.0
    } else {
        default
    };
    ensure!(
        !network::reserved(app, port)?,
        "This port belongs to a linked backend"
    );
    Ok(port)
}
