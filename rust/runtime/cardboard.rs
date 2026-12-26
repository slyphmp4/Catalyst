//! Cardboard keeps its previous installation in the server so that a restored
//! backup also restores the exact set of compatible components.
use super::{catalog, fabric, java};
use crate::{
    App, modrinth,
    transaction::{self, Batch},
    util,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

pub const LAUNCHER: &str = "fabric-server-launch.jar";
pub const CARD: &str = "MLYQ9VGP";
pub const API: &str = "P7dR8mSH";
pub const COMMON: &str = "SVKv1SZo";
const STATE: &str = ".catalyst/cardboard.json";
const PREVIOUS: &str = ".catalyst/cardboard-previous";
const SLOTS: [(&str, &str); 5] = [
    ("launcher", LAUNCHER),
    ("loader", ".catalyst/cardboard-loader.jar"),
    ("cardboard", "mods/catalyst-cardboard.jar"),
    ("api", "mods/catalyst-fabric-api.jar"),
    ("common", "mods/catalyst-icommon.jar"),
];

fn source(game: &str) -> Option<&'static str> {
    match (game, catalog::release_key(game)?) {
        ("26.2" | "26.3" | "26.4", _) => Some("fork"),
        (_, [26, 1, _] | [1, _, _]) => Some("official"),
        _ => None,
    }
}
type Catalog = HashMap<String, (Instant, Arc<Vec<Value>>)>;
static CACHE: LazyLock<Mutex<Catalog>> = LazyLock::new(Default::default);
const RELEASE_TTL: Duration = Duration::from_secs(300);
const RELEASE_BYTES: u64 = 8 * 1024 * 1024;
const RELEASE_FILE: &str = "cache/cardboard-releases.json";

fn cached_releases(file: &Path) -> Option<Vec<Value>> {
    let modified = fs::symlink_metadata(file).ok()?.modified().ok()?;
    if modified.elapsed().ok()? >= RELEASE_TTL {
        return None;
    }
    let bytes = transaction::bytes(file, RELEASE_BYTES).ok()?;
    let releases: Vec<Value> = serde_json::from_slice(&bytes).ok()?;
    (!releases.is_empty() && releases.len() <= 2000).then_some(releases)
}

/// Reuse the short-lived public list across launches. The asset origin, size,
/// version and SHA-256 are checked identically for cached and fresh metadata.
fn fork_releases(app: &App) -> Result<Vec<Value>> {
    let cache = util::safe_path(&app.root, RELEASE_FILE).ok();
    if let Some(releases) = cache.as_deref().and_then(cached_releases) {
        return Ok(releases);
    }
    let mut all = vec![];
    for page in 1..=20 {
        let releases = catalog::metadata(
            app,
            &format!(
                "https://api.github.com/repos/slyphmp4/Cardboard/releases?per_page=100&page={page}"
            ),
        )?;
        let Value::Array(mut releases) = releases else {
            bail!("Missing Cardboard release list");
        };
        let last = releases.len() < 100;
        all.append(&mut releases);
        if last {
            break;
        }
    }
    if let Some(cache) = cache
        && !all.is_empty()
    {
        let _ = util::write_json(&cache, &all);
    }
    Ok(all)
}

fn catalog_data(app: &App, project: &str) -> Result<Arc<Vec<Value>>> {
    if let Some((at, data)) = CACHE.lock().unwrap().get(project)
        && at.elapsed() < RELEASE_TTL
    {
        return Ok(data.clone());
    }
    let mut list = vec![];
    if project == "fork" {
        for r in fork_releases(app)? {
            if r["prerelease"] != false || r["draft"] != false {
                continue;
            }
            let Some(tag) = r["tag_name"].as_str() else {
                continue;
            };
            let version = tag.strip_prefix('v').unwrap_or(tag);
            let Some((game, patch)) = version.rsplit_once('.') else {
                continue;
            };
            if source(game) != Some("fork") || patch.parse::<u32>().is_err() {
                continue;
            }
            let name = format!("Cardboard-{version}.jar");
            let url =
                format!("https://github.com/slyphmp4/Cardboard/releases/download/{tag}/{name}");
            let mut assets = r["assets"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|a| a["name"] == name && a["state"] == "uploaded");
            let Some(asset) = assets.next() else { continue };
            let Some(hash) = asset["digest"]
                .as_str()
                .and_then(|h| h.strip_prefix("sha256:"))
            else {
                continue;
            };
            if assets.next().is_some()
                || asset["browser_download_url"] != url
                || hash.len() != 64
                || !hash.bytes().all(|c| c.is_ascii_hexdigit())
                || !asset["size"]
                    .as_u64()
                    .is_some_and(|s| (1..=134217728).contains(&s))
            {
                continue;
            }
            list.push(json!({"id":"fork","project_id":CARD,"version_number":version,"game_versions":[game],"file":{"url":url,"size":asset["size"],"sha256":hash}}));
        }
        list.sort_by_key(|r| {
            std::cmp::Reverse(catalog::release_key(r["version_number"].as_str().unwrap()))
        });
    } else {
        let versions = catalog::metadata(
            app,
            &format!(
                "https://api.modrinth.com/v2/project/{project}/version?loaders=%5B%22fabric%22%5D"
            ),
        )?;
        for v in versions.as_array().context("Missing Modrinth releases")? {
            if v["project_id"] != project
                || v["version_type"] != "release"
                || (!v["status"].is_null() && v["status"] != "listed")
                || !includes(&v["loaders"], "fabric")
            {
                continue;
            }
            let jars = v["files"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|f| {
                    f["filename"].as_str().is_some_and(|s| {
                        s.ends_with(".jar")
                            && !["-dev.jar", "-sources.jar", "-javadoc.jar"]
                                .iter()
                                .any(|ending| s.ends_with(ending))
                    })
                })
                .collect::<Vec<_>>();
            let Some(file) = jars
                .iter()
                .find(|f| f["primary"] == true)
                .copied()
                .or_else(|| if jars.len() == 1 { Some(jars[0]) } else { None })
            else {
                continue;
            };
            if !file["url"].as_str().is_some_and(|s| {
                s.starts_with(&format!(
                    "https://cdn.modrinth.com/data/{project}/versions/"
                ))
            }) || file["hashes"]["sha512"]
                .as_str()
                .is_none_or(|s| s.len() != 128)
            {
                continue;
            }
            let mut item = v.clone();
            item["file"] = file.clone();
            list.push(item);
        }
        list.sort_by(|a, b| {
            b["date_published"]
                .as_str()
                .cmp(&a["date_published"].as_str())
        });
    }
    let list = Arc::new(list);
    CACHE
        .lock()
        .unwrap()
        .insert(project.into(), (Instant::now(), list.clone()));
    Ok(list)
}
fn includes(array: &Value, key: &str) -> bool {
    array.as_array().is_some_and(|a| a.iter().any(|v| v == key))
}
pub fn versions(app: &App) -> Result<Vec<String>> {
    let (fork, official, api, games) = std::thread::scope(|s| {
        let fork = s.spawn(|| catalog_data(app, "fork"));
        let official = s.spawn(|| catalog_data(app, CARD));
        let api = s.spawn(|| catalog_data(app, API));
        let games = catalog::metadata(app, &format!("{}/versions/game", catalog::FABRIC));
        (
            fork.join().unwrap(),
            official.join().unwrap(),
            api.join().unwrap(),
            games,
        )
    });
    let api = api?;
    let games = games?;
    let mut result = vec![];
    for v in games
        .as_array()
        .context("Missing Fabric games")?
        .iter()
        .filter(|v| v["stable"] == true)
    {
        let Some(game) = v["version"].as_str() else {
            continue;
        };
        let cards = match source(game) {
            Some("fork") => &fork,
            Some("official") => &official,
            _ => continue,
        };
        if cards.as_ref().is_ok_and(|all| {
            all.iter().any(|v| {
                includes(&v["game_versions"], game)
                    && api
                        .iter()
                        .any(|a| includes(&a["game_versions"], game) && allowed(v, API, &a["id"]))
            })
        }) {
            result.push(game.into())
        }
    }
    if result.is_empty() {
        fork?;
        official?;
        bail!("No compatible Cardboard builds")
    }
    Ok(result)
}
fn allowed(v: &Value, project: &str, version: &Value) -> bool {
    v["dependencies"].as_array().into_iter().flatten().all(|d| {
        if d["project_id"] != project {
            return true;
        }
        let fits = d["version_id"].is_null() || d["version_id"] == *version;
        match d["dependency_type"].as_str() {
            Some("required") => fits,
            Some("incompatible") => !fits,
            _ => true,
        }
    })
}
fn saved(rel: &str) -> String {
    format!("{PREVIOUS}/{}", rel.rsplit('/').next().unwrap())
}
fn file(root: &Path, rel: &str, old: bool) -> Result<PathBuf> {
    if old {
        util::safe_path(root, &saved(rel))
    } else {
        util::safe_path(root, rel)
    }
}
pub fn state(root: &Path, game: &str, old: bool) -> Result<Value> {
    let s: Value = serde_json::from_slice(&transaction::bytes(&file(root, STATE, old)?, 16384)?)?;
    ensure!(
        s["game"] == game
            && s["info"]["source"] == source(game).context("Unsupported Cardboard game")?
            && s["info"]["version"].is_string()
            && s["info"]["api"].is_string()
            && s["installer"].is_string()
            && s["loader"].is_string()
            && s["systems"].as_array().is_some_and(|items| items
                .iter()
                .any(|v| v["projectId"] == API)
                && items.iter().all(|v| matches!(
                    v["projectId"].as_str(),
                    Some(CARD | API | COMMON)
                ) && v["versionId"].is_string())),
        "Invalid Cardboard installation"
    );
    Ok(s)
}
fn active(state: &Value, key: &str) -> bool {
    !state.is_null() && (key != "common" || state["info"]["common"].is_string())
}
fn verified(root: &Path, game: &str, old: bool) -> Result<Value> {
    let s = state(root, game, old)?;
    for (k, name) in SLOTS {
        if active(&s, k) {
            ensure!(
                s["hashes"][k] == fabric::hash(&file(root, name, old)?)?,
                "Changed system component {k}"
            );
        }
    }
    Ok(s)
}
pub fn verify(root: &Path, record: &Value) -> Result<()> {
    ensure!(
        record["jarFile"] == LAUNCHER,
        "Unsupported Cardboard launcher"
    );
    verified(
        root,
        record["version"].as_str().context("Invalid game")?,
        false,
    )?;
    Ok(())
}
pub fn describe(record: &mut Value) {
    let Some(path) = record["serverPath"].as_str() else {
        return;
    };
    let root = Path::new(path);
    let game = record["version"].as_str().unwrap_or("");
    if let Ok(s) = state(root, game, false) {
        let mut info = s["info"].clone();
        if let Ok(old) = state(root, game, true) {
            info["rollback"] = old["info"]["version"].clone();
        }
        if s["systems"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["versionId"] == "bundled")
        {
            info["common"] = json!("Bundled");
        }
        record["cardboard"] = info;
        record["fabricLoaderVersion"] = s["loader"].clone();
        record["fabricInstallerVersion"] = s["installer"].clone();
    } else {
        record["cardboard"] = Value::Null;
    }
}
fn fetch(app: &App, path: &Path, v: &Value, id: &str) -> Result<Vec<Value>> {
    let file = &v["file"];
    if let Some(hash) = file["sha256"].as_str() {
        let url = file["url"]
            .as_str()
            .context("Missing Cardboard download URL")?;
        let mut retries = 0;
        let response = loop {
            match app.http.get(url).send().and_then(|r| r.error_for_status()) {
                Ok(response) => break response,
                Err(e)
                    if retries < 2
                        && (e.is_timeout()
                            || e.is_connect()
                            || e.status().is_some_and(|s| s.is_server_error())) =>
                {
                    retries += 1;
                    std::thread::sleep(Duration::from_secs(retries));
                }
                Err(e) => return Err(e.into()),
            }
        };
        util::download_response(response, path, 128 * 1024 * 1024, |_, _| {})?;
        ensure!(
            file["size"] == fs::metadata(path)?.len(),
            "Incomplete Cardboard download"
        );
        catalog::verify_digest::<sha2::Sha256>(path, hash, "SHA-256")?;
    } else {
        modrinth::download(app, file, path)?;
    }
    let mods = fabric::inspect(path)?;
    ensure!(mods[0]["id"] == id, "Unexpected artifact for {id}");
    Ok(mods)
}
fn compatible(entries: &[Value], project: &str, version: &Value, old: &Value) -> bool {
    entries.iter().all(|e| {
        ["requires", "incompatible"].iter().all(|&key| {
            e[key].as_array().into_iter().flatten().all(|r| {
                let relevant = r["projectId"] == project
                    || r["projectId"].is_null()
                        && r["versionId"].is_string()
                        && (r["versionId"] == *old || r["versionId"] == *version);
                let fits =
                    version.is_string() && (r["versionId"].is_null() || r["versionId"] == *version);
                !relevant || fits == (key == "requires")
            })
        })
    })
}
fn system(s: &Value, project: &str) -> Value {
    s["systems"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|r| r["projectId"] == project)
        .map_or(Value::Null, |r| r["versionId"].clone())
}
fn stage(app: &App, dir: &Path, game: &str, entries: &[Value], old: &Value) -> Result<Value> {
    let publisher = source(game).context("No supported Cardboard publisher for this game")?;
    let all = catalog_data(app, if publisher == "fork" { "fork" } else { CARD })?;
    let apis = catalog_data(app, API)?;
    let card = all
        .iter()
        .find(|v| {
            includes(&v["game_versions"], game)
                && apis
                    .iter()
                    .any(|a| includes(&a["game_versions"], game) && allowed(v, API, &a["id"]))
        })
        .context("No compatible stable Cardboard")?;
    let mut mods = fetch(app, &dir.join("cardboard"), card, "cardboard")?;
    let choose = |data: &[Value], m: &Value, project: &str, id: &str| -> Result<Value> {
        for v in data {
            if includes(&v["game_versions"], game)
                && allowed(card, project, &v["id"])
                && compatible(entries, project, &v["id"], &system(old, project))
                && fabric::permits(
                    m,
                    id,
                    v["version_number"]
                        .as_str()
                        .context("Invalid component version")?,
                )?
            {
                return Ok(v.clone());
            }
        }
        bail!("No compatible stable {id} for {game}. Check installed mod version pins.")
    };
    let api = choose(&apis, &mods[0], API, "fabric-api")?;
    mods.extend(fetch(app, &dir.join("api"), &api, "fabric-api")?);
    let mut info =
        json!({"source":publisher,"version":card["version_number"],"api":api["version_number"]});
    let mut systems = vec![
        json!({"projectId":CARD,"versionId":card["id"]}),
        json!({"projectId":API,"versionId":api["id"]}),
    ];
    let required = card["dependencies"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| d["dependency_type"] == "required")
        .collect::<Vec<_>>();
    if mods
        .iter()
        .any(|m| m["id"] == "icommon" || includes(&m["provides"], "icommon"))
    {
        systems.push(json!({"projectId":COMMON,"versionId":"bundled"}));
    } else if !mods[0]["depends"]["icommon"].is_null()
        || required.iter().any(|v| v["project_id"] == COMMON)
    {
        let common = choose(&catalog_data(app, COMMON)?, &mods[0], COMMON, "icommon")?;
        mods.extend(fetch(app, &dir.join("common"), &common, "icommon")?);
        info["common"] = common["version_number"].clone();
        systems.push(json!({"projectId":COMMON,"versionId":common["id"]}));
    }
    for dep in required {
        ensure!(
            systems.iter().any(|s| (dep["project_id"].is_null()
                || dep["project_id"] == s["projectId"])
                && (dep["version_id"].is_null() || dep["version_id"] == s["versionId"])),
            "Unresolved Cardboard dependency"
        );
    }
    let loaders = fabric::list(app, game)?;
    ensure!(loaders["stale"] == false, "Refresh Fabric metadata");
    let loader = loaders["versions"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["stable"] == true)
        .filter_map(|v| v["version"].as_str())
        .find(|v| {
            mods.iter()
                .all(|m| fabric::permits(m, "fabricloader", v).unwrap_or(false))
        })
        .context("Missing compatible stable Loader")?;
    let asset = catalog::Framework::Fabric.resolve(app, game, loader)?;
    let installer = fabric::loader_versions(&asset.jar_file)
        .context("Invalid installer")?
        .1;
    asset.fetch(app, &dir.join("launcher"), |_, _| {})?;
    fabric::fetch_loader(app, loader, &dir.join("loader"))?;
    let mut state = json!({"info":info,"game":game,"loader":loader,"installer":installer,"systems":systems,"hashes":{}});
    for (key, _) in SLOTS {
        if active(&state, key) {
            state["hashes"][key] = json!(fabric::hash(&dir.join(key))?);
        }
    }
    Ok(state)
}
pub fn create(app: &App, root: &Path, game: &str) -> Result<()> {
    for name in [".catalyst", "mods", "plugins"] {
        fs::create_dir_all(util::safe_path(root, name)?)?;
    }
    publish(app, root, game, "create")?;
    Ok(())
}
pub fn apply(app: &App, id: &str, action: &str) -> Result<Value> {
    let _guard = transaction::offline(app, id)?;
    let record = app.server(id)?;
    ensure!(
        matches!(action, "update" | "rollback")
            && record["framework"] == "Cardboard"
            && record["jarFile"] == LAUNCHER,
        "Choose a managed Cardboard installation"
    );
    publish(
        app,
        &app.server_path(id)?,
        record["version"].as_str().context("Invalid game")?,
        action,
    )
}
fn publish(app: &App, root: &Path, game: &str, action: &str) -> Result<Value> {
    let old = if action == "create" {
        Value::Null
    } else {
        verified(root, game, false)?
    };
    let mut batch = Batch::new(transaction::marker(root)?)?;
    let (_, entries) = modrinth::manifest(root)?;
    let next = if action == "rollback" {
        let prior = verified(root, game, true)?;
        for (key, name) in SLOTS {
            if active(&prior, key) {
                fs::copy(file(root, name, true)?, batch.dir().join(key))?;
            }
        }
        prior
    } else {
        stage(app, batch.dir(), game, &entries, &old)?
    };
    for project in [CARD, API, COMMON] {
        ensure!(
            compatible(
                &entries,
                project,
                &system(&next, project),
                &system(&old, project)
            ),
            "Installed mod conflicts with {project}"
        );
    }
    if old["info"] == next["info"]
        && old["systems"] == next["systems"]
        && old["installer"] == next["installer"]
        && old["loader"] == next["loader"]
        && SLOTS
            .iter()
            .skip(1)
            .all(|(k, _)| old["hashes"][*k] == next["hashes"][*k])
    {
        return Ok(json!({"success":true,"updated":false}));
    }
    let mut projected = vec![];
    for (key, name) in SLOTS {
        let dest = file(root, name, false)?;
        if active(&old, key) {
            let path = batch.dir().join(format!("oldcomponent-{key}"));
            fs::copy(&dest, &path)?;
            batch.file(file(root, name, true)?, Some(path))?;
        } else {
            ensure!(!dest.try_exists()?, "Unmanaged system file {name}");
            if !old.is_null() && file(root, name, true)?.try_exists()? {
                batch.file(file(root, name, true)?, None)?;
            }
        }
        if active(&old, key) || active(&next, key) {
            let staged = active(&next, key).then(|| batch.dir().join(key));
            projected.push((dest.clone(), staged.clone()));
            batch.file(dest, staged)?;
        }
    }
    let warnings = fabric::check(
        root,
        game,
        next["loader"].as_str().context("Missing loader")?,
        java::resolve(app, false, game, true)?,
        Some(&batch.dir().join("loader")),
        &projected,
    )?;
    ensure!(
        !warnings.iter().any(|s| s.contains(" conflicts ")),
        "Cardboard conflicts: {}",
        warnings.join(", ")
    );
    if !old.is_null() {
        batch.put(file(root, STATE, true)?, serde_json::to_vec(&old)?)?;
    }
    batch.put(file(root, STATE, false)?, serde_json::to_vec(&next)?)?;
    batch.commit(|| {
        verified(root, game, false)?;
        Ok(())
    })?;
    Ok(json!({"success":true,"updated":true,"warnings":warnings}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_fresh_release_lists_can_be_reused() -> Result<()> {
        let profile = tempfile::tempdir()?;
        let file = profile.path().join("releases.json");
        for bad in ["null", "[]", "{}", "[{"] {
            fs::write(&file, bad)?;
            assert!(cached_releases(&file).is_none());
        }
        let releases = vec![json!({"tag_name":"26.4.3"})];
        util::write_json(&file, &releases)?;
        assert_eq!(cached_releases(&file).unwrap(), releases);
        fs::File::options()
            .write(true)
            .open(&file)?
            .set_modified(std::time::SystemTime::now() - RELEASE_TTL)?;
        assert!(cached_releases(&file).is_none());
        Ok(())
    }
    #[test]
    fn only_listed_games_use_the_fork() {
        for game in ["26.2", "26.3", "26.4"] {
            assert_eq!(source(game), Some("fork"));
        }
        for game in ["26.1", "26.1.2", "1.21.11"] {
            assert_eq!(source(game), Some("official"));
        }
        for game in ["26.4.1", "26.5", "26.4-SNAPSHOT", "unknown"] {
            assert_eq!(source(game), None);
        }
    }

    #[test]
    fn updates_and_rollback_respect_both_kinds_of_installed_pins() {
        let current = json!("current");
        let next = json!("next");
        for reference in [
            json!({"projectId":API,"versionId":"current"}),
            json!({"versionId":"current"}),
        ] {
            let entries = [json!({"requires":[reference]})];
            assert!(!compatible(&entries, API, &next, &current));
            assert!(compatible(&entries, API, &current, &current));
            assert!(compatible(&entries, CARD, &json!("fork"), &Value::Null));
        }
        let conflict = [json!({"incompatible":[{"projectId":COMMON}]})];
        assert!(!compatible(
            &conflict,
            COMMON,
            &json!("bundled"),
            &Value::Null
        ));
        assert!(compatible(&conflict, COMMON, &Value::Null, &Value::Null));
        let dep = json!({"dependencies":[{"dependency_type":"required","project_id":API,"version_id":"current"}]});
        assert!(allowed(&dep, API, &current));
        assert!(!allowed(&dep, API, &next));
    }
}
