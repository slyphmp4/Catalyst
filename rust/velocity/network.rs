use super::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
const FILE: &str = "velocity-networks.json";
const PENDING: &str = "velocity-networks.json.pending";
const PAPER: &str = "config/paper-global.yml";
const PROPS: &str = "server.properties";
#[derive(Deserialize, Serialize)]
struct Registry {
    version: u8,
    networks: Vec<Network>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Network {
    proxy_id: String,
    backends: Vec<Backend>,
}
#[derive(Deserialize, Serialize)]
struct Backend {
    id: String,
    alias: String,
    port: u16,
    original: Original,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Original {
    ip: Option<String>,
    port: Option<String>,
    online: Option<String>,
    enabled: Option<String>,
    secret: Option<String>,
    velocity_online: Option<String>,
}
fn load(app: &App) -> Result<Registry> {
    ensure!(
        !app.root.join(PENDING).try_exists()?,
        "Unfinished network transaction. Check velocity-networks.json.pending"
    );
    let file = util::safe_path(&app.root, FILE)?;
    if !file.try_exists()? {
        return Ok(Registry {
            version: 1,
            networks: vec![],
        });
    }
    let data: Registry = serde_json::from_slice(&transaction::bytes(&file, 2 * 1024 * 1024)?)?;
    ensure!(
        data.version == 1 && data.networks.len() <= 1000,
        "Invalid network registry"
    );
    let valid_id = |s: &str| {
        (1..=128).contains(&s.len())
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    };
    let mut ids = HashSet::new();
    let mut ports = HashSet::new();
    for net in &data.networks {
        ensure!(
            valid_id(&net.proxy_id) && ids.insert(&net.proxy_id) && net.backends.len() <= 1000,
            "Invalid or duplicate proxy"
        );
        let mut names = HashSet::new();
        for b in &net.backends {
            ensure!(
                valid_id(&b.id)
                    && ids.insert(&b.id)
                    && ports.insert(b.port)
                    && b.port >= 1024
                    && !b.alias.is_empty()
                    && b.alias.len() <= 48
                    && b.alias
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
                    && b.alias != "try"
                    && names.insert(&b.alias),
                "Invalid backend"
            );
            let o = &b.original;
            ensure!(
                o.online.as_deref().is_none_or(|v| v == "true")
                    && o.enabled.as_deref().is_none_or(|v| v == "false")
                    && [&o.ip, &o.port, &o.secret, &o.velocity_online]
                        .iter()
                        .all(|v| v
                            .as_ref()
                            .is_none_or(|s| !s.contains(['\0', '\r', '\n']) && s.len() <= 512)),
                "Invalid saved forwarding settings"
            );
        }
    }
    Ok(data)
}
pub fn linked(app: &App, id: &str) -> Result<bool> {
    Ok(load(app)?
        .networks
        .iter()
        .any(|n| n.backends.iter().any(|b| b.id == id)))
}
pub fn reserved(app: &App, port: u16) -> Result<bool> {
    Ok(load(app)?
        .networks
        .iter()
        .any(|n| n.backends.iter().any(|b| b.port == port)))
}
pub fn member(app: &App, id: &str) -> Result<bool> {
    Ok(load(app)?
        .networks
        .iter()
        .any(|n| n.proxy_id == id || n.backends.iter().any(|b| b.id == id)))
}
pub fn decorate(app: &App, records: &mut [Value]) -> Result<()> {
    let data = load(app)?;
    for s in records {
        s["proxyLink"] = Value::Null;
        s["velocityNetworkMember"] = Value::Bool(false);
        for n in &data.networks {
            if s["id"] == n.proxy_id {
                s["velocityNetworkMember"] = Value::Bool(true);
            }
            if let Some((i, b)) = n.backends.iter().enumerate().find(|(_, b)| s["id"] == b.id) {
                s["velocityNetworkMember"] = Value::Bool(true);
                s["proxyLink"] =
                    json!({"proxyId":n.proxy_id,"alias":b.alias,"port":b.port,"primary":i==0});
            }
        }
    }
    Ok(())
}

pub(super) fn property(src: &str, key: &str) -> Result<Option<String>> {
    let mut found = None;
    for line in src
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with(['#', '!']))
    {
        let k = line.split(['=', ':', ' ', '\t']).next().unwrap_or("");
        ensure!(
            !k.contains('\\') && !line.ends_with('\\'),
            "Unsupported escaped or continued properties"
        );
        if k == key {
            ensure!(found.is_none(), "Duplicate property {key}");
            let value = line[k.len()..]
                .trim_start()
                .strip_prefix(['=', ':'])
                .context("Unsupported property syntax")?;
            found = Some(value.trim().to_owned());
        }
    }
    Ok(found)
}
fn set_props(src: &str, ip: Option<&str>, port: Option<&str>, online: &str) -> Result<String> {
    let mut out = src
        .lines()
        .filter(|l| {
            !matches!(
                l.trim_start().split(['=', ':', ' ', '\t']).next(),
                Some("server-ip" | "server-port" | "online-mode")
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    for (k, v) in [
        ("server-ip", ip),
        ("server-port", port),
        ("online-mode", Some(online)),
    ] {
        property(src, k)?;
        if let Some(s) = v {
            out.push_str(&format!("\n{k}={s}"));
        }
    }
    Ok(out + "\n")
}
fn yaml(src: &str) -> Result<Value> {
    if src.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_yaml_ng::from_str(src).map_err(|_| anyhow::anyhow!("Check the Paper YAML configuration"))
}
// Replace only standard, two-space Paper scalars. Compare the parsed result with the
// intended edit to catch quoted keys, aliases or unexpected indentation.
fn forwarding(src: &str, values: [&str; 3]) -> Result<(String, [Option<String>; 3])> {
    let mut expected = yaml(src)?;
    ensure!(
        expected.is_object()
            && (expected["proxies"].is_null() || expected["proxies"].is_object())
            && (expected["proxies"]["velocity"].is_null()
                || expected["proxies"]["velocity"].is_object()),
        "Unsupported Paper config"
    );
    let mut lines: Vec<String> = src.lines().map(str::to_owned).collect();
    let mut old = std::array::from_fn(|_| None);
    for (i, key) in ["enabled", "secret", "online-mode"].iter().enumerate() {
        let mut start = 0;
        let mut end = lines.len();
        for (depth, name) in ["proxies", "velocity", key].iter().enumerate() {
            let prefix = format!("{}{}:", "  ".repeat(depth), name);
            let at = (start..end)
                .find(|j| lines[*j].starts_with(&prefix))
                .unwrap_or_else(|| {
                    lines.insert(end, prefix.clone());
                    end
                });
            let rest = lines[at][prefix.len()..].trim();
            if depth == 2 {
                ensure!(
                    !rest.contains('#'),
                    "Review commented Velocity settings before linking"
                );
                old[i] = (!rest.is_empty()).then(|| rest.to_owned());
                lines[at] = format!("{prefix} {}", values[i]);
            } else {
                ensure!(
                    rest.is_empty() || rest.starts_with('#'),
                    "Unsupported Paper mapping"
                );
                start = at + 1;
                end = (start..lines.len())
                    .find(|j| {
                        let l = &lines[*j];
                        !l.trim().is_empty()
                            && !l.trim_start().starts_with('#')
                            && l.len() - l.trim_start().len() <= depth * 2
                    })
                    .unwrap_or(lines.len());
            }
        }
        expected["proxies"]["velocity"][*key] = yaml(values[i])?;
    }
    let out = lines.join("\n") + "\n";
    ensure!(yaml(&out)? == expected, "Unsupported Paper YAML layout");
    Ok((out, old))
}
fn routes(doc: &mut DocumentMut, old: &[Backend], next: &[Backend]) -> Result<()> {
    ensure!(
        doc.get("forced-hosts")
            .and_then(Item::as_table)
            .is_some_and(Table::is_empty),
        "Manual forced hosts configured"
    );
    let table = doc
        .get_mut("servers")
        .and_then(Item::as_table_mut)
        .context("Missing Velocity routes")?;
    let order = table
        .get("try")
        .and_then(Item::as_array)
        .context("Missing fallback order")?;
    ensure!(
        table.len() == old.len() + 1
            && order.len() == old.len()
            && old.iter().enumerate().all(|(i, b)| {
                order.get(i).and_then(|v| v.as_str()) == Some(&b.alias)
                    && table.get(&b.alias).and_then(Item::as_str)
                        == Some(&format!("127.0.0.1:{}", b.port))
            }),
        "Velocity routes were changed outside Catalyst"
    );
    table.clear();
    let mut order = toml_edit::Array::new();
    for b in next {
        table.insert(&b.alias, value(format!("127.0.0.1:{}", b.port)));
        order.push(&b.alias);
    }
    table.insert("try", value(order));
    Ok(())
}
fn credentials(proxy: &Path, doc: &DocumentMut) -> Result<String> {
    let secret = text(proxy, "forwarding.secret")?.trim().to_owned();
    ensure!(
        doc.get("online-mode").and_then(Item::as_bool) == Some(true)
            && doc
                .get("player-info-forwarding-mode")
                .and_then(Item::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case("modern"))
            && doc.get("forwarding-secret-file").and_then(Item::as_str)
                == Some("forwarding.secret")
            && secret.len() == 64
            && secret.bytes().all(|b| b.is_ascii_hexdigit()),
        "Velocity requires online mode and managed modern forwarding"
    );
    Ok(secret)
}
fn check(app: &App, root: &Path, b: &Backend, secret: &str) -> Result<()> {
    let props = text(root, PROPS)?;
    let paper = yaml(&text(root, PAPER)?)?;
    let v = &paper["proxies"]["velocity"];
    ensure!(
        !crate::ngrok::reserved(app, &b.id, b.port)
            && property(&props, "server-ip")?.as_deref() == Some("127.0.0.1")
            && property(&props, "server-port")? == Some(b.port.to_string())
            && property(&props, "online-mode")?.as_deref() == Some("false")
            && v["enabled"] == true
            && v["online-mode"] == true
            && v["secret"] == secret,
        "Managed forwarding changed for {}. Check Paper, Velocity and ngrok.",
        b.alias
    );
    Ok(())
}
pub fn validate_start(app: &App, id: &str) -> Result<()> {
    for n in load(app)?.networks {
        if n.proxy_id != id && !n.backends.iter().any(|b| b.id == id) {
            continue;
        }
        let proxy = app.server_path(&n.proxy_id)?;
        transaction::ready(&proxy)?;
        ensure!(
            app.server(&n.proxy_id)?["framework"] == "Velocity",
            "Missing linked proxy"
        );
        let mut doc = parse(&text(&proxy, "velocity.toml")?)?;
        let secret = credentials(&proxy, &doc)?;
        routes(&mut doc, &n.backends, &n.backends)?;
        for b in &n.backends {
            let backend = app.server_path(&b.id)?;
            transaction::ready(&backend)?;
            ensure!(
                eligible(&app.server(&b.id)?),
                "Missing linked Paper or Purpur server"
            );
            check(app, &backend, b, &secret)?;
        }
    }
    Ok(())
}
pub fn can_link_backend(framework: &str, version: &str) -> bool {
    matches!(framework, "Paper" | "Purpur")
        && crate::runtime::catalog::release_key(version)
            .is_some_and(|[major, minor, _]| major >= 26 || major == 1 && minor >= 19)
}

fn eligible(s: &Value) -> bool {
    can_link_backend(
        s["framework"].as_str().unwrap_or_default(),
        s["version"].as_str().unwrap_or_default(),
    )
}
pub fn change(app: &App, id: &str, request: &Value) -> Result<Value> {
    let _lock = app.network.lock().unwrap();
    let target = request["backendId"].as_str().context("Select a server")?;
    let action = request["type"]
        .as_str()
        .context("Select a network action")?;
    let _proxy = transaction::offline(app, id)?;
    let _backend = transaction::offline(app, target)?;
    let server = app.server(target)?;
    ensure!(
        app.server(id)?["framework"] == "Velocity" && eligible(&server),
        "Choose a Velocity proxy and Paper or Purpur 1.19+"
    );
    let proxy = app.server_path(id)?;
    let root = app.server_path(target)?;
    let mut data = load(app)?;
    let mut n = if let Some(i) = data.networks.iter().position(|n| n.proxy_id == id) {
        data.networks.remove(i)
    } else {
        Network {
            proxy_id: id.into(),
            backends: vec![],
        }
    };
    let mut doc = parse(&text(&proxy, "velocity.toml")?)?;
    let secret = credentials(&proxy, &doc)?;
    let old = std::mem::take(&mut n.backends);
    let mut next = Vec::new();
    let props = text(&root, PROPS)?;
    let paper = text(&root, PAPER)?;
    let mut batch = Batch::new(app.root.join(PENDING))?;
    let mut restore = None;
    if action == "attach" {
        ensure!(!linked(app, target)?, "Already linked to a proxy");
        if crate::ngrok::reserved(app, target, 0) && request["stopTunnel"] != true {
            return Ok(json!({
                "success":false, "code":"BACKEND_TUNNEL_ACTIVE",
                "error":"This server has an active ngrok tunnel. Stopping it will disconnect the public address."
            }));
        }
        ensure!(
            yaml(&text(&root, "spigot.yml")?)?["settings"]["bungeecord"] != true,
            "Disable BungeeCord first"
        );
        let port = available(app, 25566)?;
        let online = property(&props, "online-mode")?;
        let (updated, [enabled, previous, velocity_online]) =
            forwarding(&paper, ["true", &format!("\"{secret}\""), "true"])?;
        ensure!(
            online.as_deref().is_none_or(|v| v == "true")
                && enabled.as_deref().is_none_or(|v| v == "false"),
            "Backend already uses custom authentication"
        );
        let original = Original {
            ip: property(&props, "server-ip")?,
            port: property(&props, "server-port")?,
            online,
            enabled,
            secret: previous,
            velocity_online,
        };
        let raw = server["name"].as_str().unwrap_or("").to_ascii_lowercase();
        let base = raw.replace(|c: char| !c.is_ascii_alphanumeric() && c != '_', "-");
        let base = base.trim_matches('-');
        let base = if base.is_empty() {
            "server"
        } else {
            &base[..base.len().min(32)]
        };
        let mut alias = base.to_owned();
        let mut i = 2;
        while matches!(alias.as_str(), "try" | "all") || old.iter().any(|b| b.alias == alias) {
            alias = format!("{base}-{i}");
            i += 1;
        }
        batch.put(util::safe_path(&root, PAPER)?, updated)?;
        batch.put(
            util::safe_path(&root, PROPS)?,
            set_props(&props, Some("127.0.0.1"), Some(&port.to_string()), "false")?,
        )?;
        next.push(Backend {
            id: target.into(),
            alias,
            port,
            original,
        });
    } else if action == "detach" {
        let b = old
            .iter()
            .find(|b| b.id == target)
            .context("Not linked to this proxy")?;
        check(app, &root, b, &secret)?;
        let o = &b.original;
        restore = Some((
            set_props(&props, o.ip.as_deref(), o.port.as_deref(), "true")?,
            forwarding(
                &paper,
                [
                    "false",
                    o.secret.as_deref().unwrap_or("''"),
                    o.velocity_online.as_deref().unwrap_or("true"),
                ],
            )?
            .0,
        ));
    } else {
        ensure!(
            action == "primary" && old.iter().any(|b| b.id == target),
            "Invalid primary server"
        );
    }
    routes(&mut doc, &old, &[])?;
    n.backends = old;
    match action {
        "detach" => n.backends.retain(|b| b.id != target),
        "primary" => n.backends.sort_by_key(|b| b.id != target),
        _ => n.backends.extend(next),
    }
    routes(&mut doc, &[], &n.backends)?;
    batch.put(util::safe_path(&proxy, "velocity.toml")?, doc.to_string())?;
    if let Some((p, y)) = restore {
        batch.put(util::safe_path(&root, PROPS)?, p)?;
        batch.put(util::safe_path(&root, PAPER)?, y)?;
    }
    if !n.backends.is_empty() {
        data.networks.push(n);
    }
    let registry = serde_json::to_vec_pretty(&data)?;
    ensure!(
        registry.len() <= 2 * 1024 * 1024,
        "Network registry too large"
    );
    batch.put(util::safe_path(&app.root, FILE)?, registry)?;
    if action == "attach" {
        if request["stopTunnel"] == true {
            crate::ngrok::stop_for_link(app, target)?;
        }
        ensure!(
            !crate::ngrok::reserved(app, target, 0),
            "The backend tunnel is still active"
        );
    }
    batch.commit(|| Ok(()))?;
    Ok(json!({"success":true}))
}
