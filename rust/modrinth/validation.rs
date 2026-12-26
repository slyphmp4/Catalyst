//! Check catalog targets and the projected contents of the actual server folders.
use super::*;
use crate::{
    runtime::{cardboard, catalog, fabric},
    transaction,
};
use anyhow::ensure;

pub(super) fn target<'a>(
    record: &Value,
    kind: &str,
    game: &'a str,
) -> Result<(&'static str, Option<&'a str>)> {
    let loader = match (text(record, "framework"), kind) {
        (Some("Fabric" | "Cardboard"), "mod") => "fabric",
        (Some("Forge"), "mod") => "forge",
        (Some("Paper" | "Purpur"), "plugin") => "paper",
        (Some("Velocity"), "plugin") => return Ok(("velocity", None)),
        (Some("Cardboard"), "plugin") => "cardboard",
        _ => bail!("This content type isn't supported by this server"),
    };
    Ok((loader, Some(game)))
}

pub(super) fn loaders(loader: &str) -> Vec<&str> {
    match loader {
        "cardboard" | "paper" => vec!["paper", "spigot", "bukkit"],
        _ => vec![loader],
    }
}

pub(super) fn eligible(version: &Value, loader: Option<&str>, game: Option<&str>) -> bool {
    loader.is_none_or(|loader| {
        loaders(loader).into_iter().any(|name| {
            version["loaders"]
                .as_array()
                .is_some_and(|v| v.iter().any(|tag| tag == name))
        })
    }) && game.is_none_or(|game| {
        version["game_versions"]
            .as_array()
            .is_some_and(|v| v.iter().any(|item| item == game))
    })
}

pub(super) fn artifact<'a>(v: &'a Value, loader: Option<&str>) -> Option<&'a Value> {
    let mut named = vec![];
    let mut neutral = vec![];
    let allowed = loader.map(loaders).unwrap_or_default();
    for file in v["files"].as_array()? {
        let Some(name) = text(file, "filename") else {
            continue;
        };
        let name = name.to_ascii_lowercase();
        if !name.ends_with(".jar")
            || ["-sources.jar", "-dev.jar", "-javadoc.jar"]
                .iter()
                .any(|suffix| name.ends_with(suffix))
        {
            continue;
        }
        let tags: Vec<_> = name
            .split(['-', '_', '+', '.'])
            .filter(|tag| {
                matches!(
                    *tag,
                    "forge"
                        | "neoforge"
                        | "quilt"
                        | "fabric"
                        | "velocity"
                        | "bungee"
                        | "bungeecord"
                        | "sponge"
                        | "waterfall"
                        | "paper"
                        | "spigot"
                        | "bukkit"
                        | "purpur"
                        | "folia"
                )
            })
            .collect();
        if loader.is_none() || tags.is_empty() {
            neutral.push(file);
        } else if tags.iter().any(|t| {
            allowed.contains(t)
                && v["loaders"]
                    .as_array()
                    .is_some_and(|all| all.iter().any(|x| x == *t))
        }) {
            named.push(file);
        }
    }
    let pool = if named.is_empty() { neutral } else { named };
    if pool.len() == 1 {
        return pool.first().copied();
    }
    let mut primary = pool.into_iter().filter(|file| file["primary"] == true);
    let first = primary.next()?;
    primary.next().is_none().then_some(first)
}
pub(super) fn valid_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
}
pub(super) fn references(e: &Value, key: &str) -> Result<()> {
    if let Some(list) = e.get(key) {
        let refs = array(list)?;
        ensure!(refs.len() <= 1024, "Too many dependencies");
        for r in refs {
            ensure!(
                !r["projectId"].is_null() || !r["versionId"].is_null(),
                "Empty dependency reference"
            );
            for k in ["projectId", "versionId"] {
                ensure!(
                    r[k].is_null() || text(r, k).is_some_and(valid_id),
                    "Invalid dependency reference"
                );
            }
        }
    }
    Ok(())
}
pub(super) fn constraints(entries: &[Value], systems: &[Value]) -> Result<()> {
    for entry in entries {
        for key in ["requires", "incompatible"] {
            references(entry, key)?;
            for r in entry[key].as_array().into_iter().flatten() {
                let matches = entries
                    .iter()
                    .filter(|e| e["projectType"] == entry["projectType"])
                    .chain(systems.iter())
                    .any(|other| {
                        (r["projectId"].is_null() || other["projectId"] == r["projectId"])
                            && (r["versionId"].is_null() || other["versionId"] == r["versionId"])
                    });
                ensure!(
                    matches == (key == "requires"),
                    "{} {key} {r}",
                    text(entry, "title").unwrap_or("Installed project")
                );
            }
        }
    }
    Ok(())
}

pub(super) fn systems(root: &Path, record: &Value) -> Result<Value> {
    if record["framework"] != "Cardboard" {
        return Ok(Value::Null);
    }
    cardboard::verify(root, record)?;
    cardboard::state(
        root,
        text(record, "version").context("Missing version")?,
        false,
    )
}
pub(super) fn managed(id: &str, state: &Value) -> bool {
    !state.is_null() && matches!(id, cardboard::API | cardboard::CARD | cardboard::COMMON)
}

fn descriptor(path: &Path, proxy: bool, game: &str) -> Result<(Vec<String>, Vec<String>)> {
    let mut zip = zip::ZipArchive::new(io::Cursor::new(transaction::bytes(
        path,
        128 * 1024 * 1024,
    )?))?;
    let file = if proxy {
        "velocity-plugin.json"
    } else if zip
        .file_names()
        .flatten()
        .any(|name| name == "paper-plugin.yml")
    {
        "paper-plugin.yml"
    } else {
        "plugin.yml"
    };
    let mut raw = String::new();
    zip.by_name(file)
        .with_context(|| format!("Missing {file}"))?
        .take(131073)
        .read_to_string(&mut raw)?;
    ensure!(raw.len() <= 131072, "Oversized plugin descriptor");
    let v: Value = if proxy {
        serde_json::from_str(&raw)?
    } else {
        serde_yaml_ng::from_str(&raw)?
    };
    let name = text(&v, if proxy { "id" } else { "name" }).context("Missing plugin identity")?;
    let main = text(&v, "main").context("Missing plugin entry point")?;
    ensure!(
        main.contains('.')
            && main.split('.').all(|s| !s.is_empty()
                && s.chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '_' | '$'))),
        "Invalid plugin entry point"
    );
    let mut provides = vec![name.to_ascii_lowercase()];
    let mut requires = Vec::new();
    if proxy {
        ensure!(
            name.len() <= 64
                && name.starts_with(|c: char| c.is_ascii_lowercase())
                && name.bytes().all(|b| b.is_ascii_lowercase()
                    || b.is_ascii_digit()
                    || matches!(b, b'_' | b'-')),
            "Invalid Velocity plugin ID"
        );
        for item in v["dependencies"].as_array().into_iter().flatten() {
            if item["optional"] != true {
                requires.push(
                    text(item, "id")
                        .context("Missing plugin dependency")?
                        .to_ascii_lowercase(),
                );
            }
        }
    } else {
        if let Some(api) = v.get("api-version") {
            let raw = api
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| api.to_string());
            ensure!(
                catalog::release_key(&raw).context("Invalid plugin API")?
                    <= catalog::release_key(game).context("Invalid Minecraft version")?,
                "{name} requires API {raw}"
            );
        }
        for (key, names) in [("provides", &mut provides), ("depend", &mut requires)] {
            if let Some(list) = v.get(key) {
                for n in array(list)? {
                    names.push(
                        n.as_str()
                            .context("Invalid plugin dependencies")?
                            .to_ascii_lowercase(),
                    );
                }
            }
        }
        for group in ["server", "bootstrap"] {
            for (id, spec) in v["dependencies"][group].as_object().into_iter().flatten() {
                if spec["required"] != false {
                    requires.push(id.to_ascii_lowercase());
                }
            }
        }
    }
    Ok((provides, requires))
}
type Staged = (PathBuf, Option<PathBuf>);
fn plugins(root: &Path, game: &str, proxy: bool, changes: &[Staged]) -> Result<()> {
    let dir = util::safe_path(root, "plugins")?;
    let mut files = vec![];
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("jar"))
                && !changes.iter().any(|(target, _)| same_path(target, &path))
            {
                files.push(path);
            }
        }
    }
    files.extend(changes.iter().filter_map(|(_, path)| path.clone()));
    ensure!(files.len() <= 256, "Too many plugins to verify");
    let mut provided = HashSet::new();
    let mut needed = vec![];
    for file in files {
        let (names, deps) = descriptor(&file, proxy, game).with_context(|| {
            format!(
                "Checking {}",
                file.file_name().unwrap_or_default().to_string_lossy()
            )
        })?;
        for name in names {
            ensure!(provided.insert(name.clone()), "Duplicate plugin {name}");
        }
        needed.extend(deps);
    }
    for id in needed {
        ensure!(provided.contains(&id), "Required plugin {id} is missing");
    }
    Ok(())
}

pub(super) fn check(
    root: &Path,
    record: &Value,
    kind: &str,
    state: &Value,
    changes: &[Staged],
) -> Result<Vec<String>> {
    let game = text(record, "version").context("Missing game version")?;
    let (loader, _) = target(record, kind, game)?;
    if kind == "plugin" {
        plugins(root, game, loader == "velocity", changes)?;
    }
    if loader != "fabric" {
        return Ok(vec![]);
    }
    let version = text(state, "loader")
        .or_else(|| text(record, "fabricLoaderVersion"))
        .or_else(|| fabric::loader_versions(text(record, "jarFile")?).map(|v| v.0))
        .context("Unknown Fabric loader")?;
    let library = if state.is_null() {
        util::safe_path(root, &format!(".catalyst/loader-{version}.jar"))?
    } else {
        util::safe_path(root, ".catalyst/cardboard-loader.jar")?
    };
    fabric::check(
        root,
        game,
        version,
        crate::runtime::java::required(game, false),
        library.is_file().then_some(library.as_path()),
        changes,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hybrid_catalog_separates_jar_targets_even_when_the_primary_is_wrong() -> Result<()> {
        let version = json!({
            "loaders":["bukkit","velocity","fabric"],
            "game_versions":["26.3"],
            "files":[
                {"filename":"example-velocity.jar","primary":true},
                {"filename":"example-bukkit.jar"},
                {"filename":"example-fabric.jar"},
                {"filename":"example-bukkit-sources.jar"}
            ]
        });
        let server = json!({"framework":"Cardboard"});
        for (kind, expected) in [
            ("mod", "example-fabric.jar"),
            ("plugin", "example-bukkit.jar"),
        ] {
            let (loader, game) = target(&server, kind, "26.3")?;
            assert!(eligible(&version, Some(loader), game));
            assert!(!eligible(&version, Some(loader), Some("26.4")));
            assert_eq!(
                artifact(&version, Some(loader)).unwrap()["filename"],
                expected
            );
        }
        let proxy = json!({"framework":"Velocity"});
        assert_eq!(target(&proxy, "plugin", "3.5.1")?, ("velocity", None));
        assert!(target(&proxy, "mod", "3.5.1").is_err());
        assert!(artifact(&version, Some("forge")).is_none());
        assert!(
            artifact(
                &json!({"files":[{"filename":"a.jar"},{"filename":"b.jar"}]}),
                Some("fabric")
            )
            .is_none()
        );
        Ok(())
    }

    #[test]
    fn pins_require_the_right_platform_and_system_component() -> Result<()> {
        let mut entries = vec![
            json!({"projectType":"mod","requires":[{"projectId":"shared","versionId":"v1"},{"projectId":cardboard::API,"versionId":"api1"}]}),
            json!({"projectType":"plugin","projectId":"shared","versionId":"v1"}),
        ];
        let systems = [json!({"projectId":cardboard::API,"versionId":"api1"})];
        assert!(constraints(&entries, &systems).is_err());
        entries[1]["projectType"] = json!("mod");
        constraints(&entries, &systems)?;
        assert!(constraints(&entries, &[]).is_err());
        entries[0]["incompatible"] = json!([{"versionId":"api1"}]);
        assert!(constraints(&entries, &systems).is_err());
        entries[0]["incompatible"] = json!([{"versionId":"api2"}]);
        constraints(&entries, &systems)
    }
}
