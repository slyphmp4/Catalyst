use super::{
    catalog::{self, FABRIC, Framework, path_segment},
    java,
};
use crate::{
    App, store,
    transaction::{self, Batch},
    util,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

type Loaders = HashMap<String, (Instant, Vec<Value>)>;
static CACHE: LazyLock<Mutex<Loaders>> = LazyLock::new(Default::default);
pub fn list(app: &App, game: &str) -> Result<Value> {
    ensure!(
        catalog::release_key(game).is_some(),
        "Invalid Minecraft version"
    );
    let mut cache = CACHE.lock().unwrap();
    let old = cache.get(game);
    if let Some((at, all)) = old
        && at.elapsed() < Duration::from_secs(300)
    {
        return Ok(json!({"versions":all,"stale":false}));
    }
    let data = match catalog::metadata(app, &format!("{FABRIC}/versions/loader/{game}")) {
        Ok(data) => data,
        Err(e) => {
            if let Some((_, all)) = old {
                return Ok(json!({"versions":all,"stale":true}));
            } else {
                return Err(e);
            }
        }
    };
    let mut items = vec![];
    for v in data.as_array().context("Missing loader list")? {
        let version = path_segment(v["loader"]["version"].as_str().context("Missing loader")?)?;
        let stable = v["loader"]["stable"]
            .as_bool()
            .context("Missing release channel")?;
        items.push(json!({"version":version,"stable":stable}));
    }
    ensure!(
        !items.is_empty() && items.len() <= 4096,
        "Invalid Fabric loader catalog"
    );
    if cache.len() >= 32 {
        cache.clear()
    }
    cache.insert(game.to_owned(), (Instant::now(), items.clone()));
    Ok(json!({"versions":items,"stale":false}))
}
pub(super) fn resolve_loader(app: &App, game: &str, selection: &str) -> Result<String> {
    let data = list(app, game)?;
    ensure!(
        data["stale"] == false,
        "Refresh the loader catalog before installing"
    );
    data["versions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| match selection {
            "stable" => v["stable"] == true,
            "latest" => true,
            _ => v["version"] == selection,
        })
        .and_then(|v| v["version"].as_str())
        .map(str::to_owned)
        .context("This Fabric Loader is not available for the selected Minecraft version")
}
pub fn loader_versions(name: &str) -> Option<(&str, &str)> {
    name.strip_suffix(".jar")?
        .split_once("-loader.")?
        .1
        .split_once("-launcher.")
}
pub fn fetch_loader(app: &App, version: &str, path: &Path) -> Result<()> {
    path_segment(version)?;
    let url = format!(
        "https://maven.fabricmc.net/net/fabricmc/fabric-loader/{version}/fabric-loader-{version}.jar"
    );
    let response = app.http.get(&url).send()?.error_for_status()?;
    ensure!(response.url().as_str() == url, "Untrusted loader redirect");
    util::download_response(response, path, 16 * 1024 * 1024, |_, _| {})?;
    let meta = inspect(path)?;
    ensure!(
        meta[0]["id"] == "fabricloader" && meta[0]["version"] == version,
        "Unexpected loader artifact"
    );
    Ok(())
}
pub fn apply(app: &App, id: &str, selection: &str) -> Result<Value> {
    let _guard = transaction::offline(app, id)?;
    let record = app.server(id)?;
    ensure!(record["framework"] == "Fabric", "Choose a Fabric server");
    let root = app.server_path(id)?;
    let game = record["version"]
        .as_str()
        .context("Missing Minecraft version")?;
    let old = record["jarFile"].as_str().context("Unknown launcher")?;
    let ram = record["ramMB"]
        .as_u64()
        .context("Missing RAM configuration")?;
    ensure!(
        old.starts_with(&format!("fabric-server-mc.{game}-loader.")),
        "Only managed launchers can be upgraded"
    );
    let (old_version, _) = loader_versions(old).context("Unrecognized Fabric launcher")?;
    let old_target = util::safe_path(&root, path_segment(old)?)?;
    let old_hash = hash(&old_target)?;
    let script = util::safe_path(&root, "start.bat")?;
    let had_script = script.try_exists()?;
    ensure!(
        !script.try_exists()?
            || transaction::text(&root, "start.bat")? == store::start_bat(ram, old)?,
        "Custom start.bat detected. Review the script before updating."
    );
    let mut batch = Batch::new(transaction::marker(&root)?)?;
    let rollback = selection == "rollback";
    let backup = util::safe_path(&root, ".catalyst/fabric-previous.json")?;
    let next = if rollback {
        let data = util::read_json(&backup)?;
        let name = path_segment(data["jarFile"].as_str().context("No previous launcher")?)?;
        ensure!(
            name.starts_with(&format!("fabric-server-mc.{game}-loader.")),
            "Wrong game version"
        );
        catalog::verify_digest::<Sha256>(
            &util::safe_path(&root, name)?,
            data["hash"]
                .as_str()
                .context("Missing previous launcher hash")?,
            "SHA-256",
        )?;
        name.to_owned()
    } else {
        let asset = Framework::Fabric.resolve(app, game, selection)?;
        if asset.jar_file == old {
            return Ok(json!({"success":true,"updated":false}));
        }
        let staged = batch.dir().join("launcher");
        asset.fetch(app, &staged, |_, _| {})?;
        let target = util::safe_path(&root, path_segment(&asset.jar_file)?)?;
        if target.try_exists()? {
            ensure!(
                hash(&target)? == hash(&staged)?,
                "A different file already exists at the target launcher path"
            );
        } else {
            batch.file(target, Some(staged))?;
        }
        asset.jar_file
    };
    let (version, installer) = loader_versions(&next).context("Invalid launcher")?;
    let loader = batch.dir().join("loader");
    let cached = util::safe_path(&root, &format!(".catalyst/loader-{version}.jar"))?;
    if cached.is_file() {
        fs::copy(&cached, &loader)?;
    } else {
        fetch_loader(app, version, &loader)?;
        batch.file(cached, Some(loader.clone()))?;
    }
    let warnings = check(
        &root,
        game,
        version,
        java::resolve(app, false, game, false)?,
        Some(&loader),
        &[],
    )?;
    // Keep the original loader metadata with the original launcher for offline rollback.
    if !rollback && old_version != version {
        let prior_cache = util::safe_path(&root, &format!(".catalyst/loader-{old_version}.jar"))?;
        if !prior_cache.try_exists()? {
            let previous = batch.dir().join("previous-loader");
            fetch_loader(app, old_version, &previous)?;
            batch.file(prior_cache, Some(previous))?;
        }
    }
    let current = app.server(id)?;
    ensure!(
        current["jarFile"] == old
            && record["version"] == current["version"]
            && current["ramMB"] == ram
            && hash(&old_target)? == old_hash
            && had_script == script.try_exists()?
            && (!had_script
                || transaction::text(&root, "start.bat")? == store::start_bat(ram, old)?),
        "The launch configuration changed during the update"
    );
    batch.put(
        backup,
        serde_json::to_vec(&json!({"jarFile":old,"hash":old_hash}))?,
    )?;
    batch.put(script, store::start_bat(ram, &next)?)?;
    batch.commit(||{
        app.patch_server(id,json!({"jarFile":next,"fabricLoaderVersion":version,"fabricInstallerVersion":installer}))?;
        Ok(())
    })?;
    Ok(json!({"success":true,"updated":true,"warnings":warnings}))
}
pub fn hash(path: &Path) -> Result<String> {
    Ok(hex::encode(Sha256::digest(transaction::bytes(
        path,
        128 * 1024 * 1024,
    )?)))
}
fn semantic(s: &str) -> Option<([u32; 16], Option<semver::Prerelease>)> {
    let s = s.split('+').next()?;
    let (base, pre) = s.split_once('-').map_or((s, None), |(b, p)| (b, Some(p)));
    let mut parts = [0; 16];
    for (i, p) in base.split('.').enumerate() {
        *parts.get_mut(i)? = p.parse().ok()?;
    }
    Some((
        parts,
        match pre {
            Some(v) => Some(semver::Prerelease::new(v).ok()?),
            None => None,
        },
    ))
}
fn term(s: &str, v: &str) -> Result<bool> {
    if v == "*" {
        return Ok(true);
    }
    let op = [">=", "<=", ">", "<", "^", "~", "="]
        .into_iter()
        .find(|p| v.starts_with(p))
        .unwrap_or("");
    let t = &v[op.len()..];
    if let Some((base, "x" | "X" | "*")) = t.rsplit_once('.') {
        ensure!(matches!(op, "" | "="), "Invalid wildcard predicate");
        let n = base.split('.').count();
        let a = semantic(s).context("Invalid version")?.0;
        let b = semantic(base).context("Invalid wildcard")?.0;
        return Ok(a[..n] == b[..n]);
    }
    ensure!(
        !t.is_empty() && !t.contains(['|', '*', ',']),
        "Unsupported version predicate {v}"
    );
    let (Some((a, ap)), Some((b, bp))) = (semantic(s), semantic(t)) else {
        ensure!(matches!(op, "" | "="), "Cannot compare {s} and {v}");
        return Ok(t == s);
    };
    let order = a.cmp(&b).then_with(|| match (ap, bp) {
        (Some(a), Some(b)) => a.cmp(&b),
        (a, b) => a.is_none().cmp(&b.is_none()),
    });
    Ok(match op {
        ">=" => order.is_ge(),
        "<=" => order.is_le(),
        ">" => order.is_gt(),
        "<" => order.is_lt(),
        "^" => order.is_ge() && a[0] == b[0],
        "~" => order.is_ge() && a[..2] == b[..2],
        _ => order.is_eq(),
    })
}
pub fn matches(s: &str, predicate: &Value) -> Result<bool> {
    let choices = predicate
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(predicate));
    ensure!(
        (1..=64).contains(&choices.len()),
        "Invalid version constraint"
    );
    let mut ok = false;
    for c in choices {
        let p = c.as_str().context("Invalid version predicate")?;
        ensure!(
            p.len() <= 512 && !p.trim().is_empty(),
            "Invalid version predicate"
        );
        let mut all = true;
        for v in p.split_whitespace() {
            all &= term(s, v)?;
        }
        ok |= all;
    }
    Ok(ok)
}
pub fn permits(m: &Value, id: &str, version: &str) -> Result<bool> {
    Ok(
        (m["depends"][id].is_null() || matches(version, &m["depends"][id])?)
            && (m["breaks"][id].is_null() || !matches(version, &m["breaks"][id])?),
    )
}
fn scan(raw: &[u8], out: &mut Vec<Value>, depth: usize, budget: &mut usize) -> Result<()> {
    ensure!(depth <= 8 && out.len() < 512, "Too many nested Fabric mods");
    let mut zip = zip::ZipArchive::new(Cursor::new(raw))?;
    let mut metadata = String::new();
    zip.by_name("fabric.mod.json")
        .context("Missing fabric.mod.json")?
        .take(1024 * 1024 + 1)
        .read_to_string(&mut metadata)?;
    ensure!(metadata.len() <= 1024 * 1024, "Oversized mod metadata");
    let mut m: Value = serde_json::from_str(&metadata)?;
    if depth > 0 && m["environment"] == "client" {
        return Ok(());
    }
    ensure!(
        m["id"].is_string() && m["version"].is_string() && m["environment"] != "client",
        "Invalid or client-only Fabric mod"
    );
    let nested = m["jars"].as_array().cloned().unwrap_or_default();
    m["_hash"] = json!(hex::encode(Sha256::digest(raw)));
    m["_nested"] = json!(depth != 0);
    out.push(m);
    for entry in nested {
        let name = entry["file"].as_str().context("Invalid nested JAR")?;
        ensure!(
            name.ends_with(".jar")
                && !name.contains('\\')
                && name.split('/').all(|c| !matches!(c, "" | "." | "..")),
            "Invalid nested path"
        );
        let mut bytes = Vec::new();
        let max = (*budget).min(32 * 1024 * 1024);
        zip.by_name(name)?
            .take(max as u64 + 1)
            .read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= max, "Nested mod size limit exceeded");
        *budget -= bytes.len();
        scan(&bytes, out, depth + 1, budget)?;
    }
    Ok(())
}
pub fn inspect(path: &Path) -> Result<Vec<Value>> {
    let mut items = vec![];
    scan(
        &transaction::bytes(path, 128 * 1024 * 1024)?,
        &mut items,
        0,
        &mut (128 * 1024 * 1024),
    )
    .with_context(|| {
        format!(
            "Inspecting {}",
            path.file_name().unwrap_or_default().to_string_lossy()
        )
    })?;
    Ok(items)
}
pub fn check(
    root: &Path,
    game: &str,
    loader: &str,
    java: u32,
    libraries: Option<&Path>,
    changes: &[(PathBuf, Option<PathBuf>)],
) -> Result<Vec<String>> {
    ensure!(
        !util::safe_path(root, "config/fabric_loader_dependencies.json")?.try_exists()?,
        "Review Fabric dependency overrides first"
    );
    let folder = util::safe_path(root, "mods")?;
    let mut items = vec![];
    if let Some(path) = libraries {
        let packaged = inspect(path)?;
        ensure!(
            packaged[0]["id"] == "fabricloader" && packaged[0]["version"] == loader,
            "Wrong loader metadata"
        );
        items.extend(packaged.into_iter().skip(1));
    }
    if folder.try_exists()? {
        for entry in fs::read_dir(&folder)? {
            let path = entry?.path();
            if changes.iter().any(|(target, _)| target == &path)
                || path.extension().is_some_and(|s| s == "disabled")
            {
                continue;
            }
            ensure!(
                path.extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("jar")),
                "Review unverified content in mods"
            );
            items.extend(inspect(&path)?);
            ensure!(items.len() <= 4096, "Too many Fabric mods");
        }
    }
    for (target, stage) in changes {
        if target.parent() == Some(&folder)
            && let Some(path) = stage
        {
            items.extend(inspect(path)?);
        }
    }
    let java = java.to_string();
    let mut versions = HashMap::from([
        ("minecraft", game),
        ("fabricloader", loader),
        ("java", java.as_str()),
    ]);
    let mut hashes = HashMap::new();
    for m in &items {
        let id = m["id"].as_str().unwrap();
        let ver = m["version"].as_str().unwrap();
        if let Some(prev) = hashes.insert(id, &m["_hash"]) {
            ensure!(
                prev == &m["_hash"] && m["_nested"] == true,
                "Duplicate mod {id}"
            );
        }
        versions.insert(id, ver);
        for alias in m["provides"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            versions.entry(alias).or_insert(ver);
        }
    }
    let mut warnings = vec![];
    for m in &items {
        for key in ["depends", "breaks", "conflicts", "recommends"] {
            for (id, p) in m[key].as_object().into_iter().flatten() {
                let found = versions
                    .get(id.as_str())
                    .map(|s| matches(s, p))
                    .transpose()?
                    .unwrap_or(false);
                if found == matches!(key, "breaks" | "conflicts") {
                    let msg = format!("{} {key} {id} {p}", m["id"]);
                    if matches!(key, "depends" | "breaks") {
                        bail!("{msg}")
                    }
                    warnings.push(msg);
                }
            }
        }
    }
    Ok(warnings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn jar(metadata: Value, nested: Option<&[u8]>) -> Result<Vec<u8>> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        writer.start_file("fabric.mod.json", SimpleFileOptions::default())?;
        serde_json::to_writer(&mut writer, &metadata)?;
        if let Some(inner) = nested {
            writer.start_file("META-INF/jars/library.jar", SimpleFileOptions::default())?;
            writer.write_all(inner)?;
        }
        Ok(writer.finish()?.into_inner())
    }

    #[test]
    fn ranges_respect_prereleases_build_suffixes_and_or_groups() -> Result<()> {
        assert!(matches(
            "0.170.0+26.4.1",
            &json!([">=0.169 <0.171", "0.180.x"])
        )?);
        assert!(matches("0.180.1", &json!("0.180.x"))?);
        assert!(!matches("0.20.1-beta.1", &json!(">=0.20.1"))?);
        assert!(matches("26.4.1", &json!("~26.4"))?);
        assert!(!matches("26.5", &json!("~26.4"))?);
        assert!(matches("26.4", &json!("26.3 || 26.4")).is_err());
        Ok(())
    }

    #[test]
    fn inspect_nested_dependencies_and_validate_the_projected_mods_folder() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dir = root.path().join("mods");
        fs::create_dir(&dir)?;
        let shared = jar(
            json!({"id":"library","version":"2.1","provides":["common"]}),
            None,
        )?;
        let parent = jar(
            json!({"id":"servermod","version":"1","jars":[{"file":"META-INF/jars/library.jar"}],
            "depends":{"common":">=2","minecraft":"26.4","fabricloader":">=0.20.1"},"recommends":{"extra":"*"}}),
            Some(&shared),
        )?;
        let name = dir.join("parent.jar");
        fs::write(&name, &parent)?;
        let check_changes = |loader: &str, changes: &[(PathBuf, Option<PathBuf>)]| {
            check(root.path(), "26.4", loader, 25, None, changes)
        };
        let warnings = check_changes("0.20.1", &[])?;
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("extra"));
        assert!(check_changes("0.20.0", &[]).is_err());
        let staged = root.path().join("staged");
        fs::write(&staged, &parent)?;
        assert!(check_changes("0.20.1", &[(dir.join("dup.jar"), Some(staged.clone()))]).is_err());
        check_changes("0.20.1", &[(name, Some(staged.clone()))])?;
        fs::write(
            &staged,
            jar(
                json!({"id":"clientmod","version":"1","environment":"client"}),
                None,
            )?,
        )?;
        assert!(inspect(&staged).is_err());
        fs::write(
            &staged,
            jar(
                json!({"id":"example","version":"1","jars":[{"file":"../library.jar"}]}),
                None,
            )?,
        )?;
        assert!(inspect(&staged).is_err());
        Ok(())
    }
}
