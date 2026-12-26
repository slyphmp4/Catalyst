mod validation;
use crate::transaction;
use crate::{App, util};
use anyhow::ensure;
use anyhow::{Context, Result, bail};
use reqwest::Url;
use serde_json::{Value, json};
use sha1::{Digest, Sha1};
use sha2::Sha512;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

const API: &str = "https://api.modrinth.com/v2/";
const UA: &str = "Catalyst/2.0 (Modrinth API)";
const TTL: Duration = Duration::from_secs(300);
// Never hold this lock across a download. Per-server operations already
// exclude concurrent changes through transaction::offline.
static COMMIT_LOCK: Mutex<()> = Mutex::new(());
type Responses = HashMap<Url, (Instant, Arc<Value>)>;
static CACHE: LazyLock<Mutex<Responses>> = LazyLock::new(Mutex::default);

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value[key].as_str().filter(|s| !s.is_empty())
}

fn project_id(value: &Value) -> Result<&str> {
    text(value, "projectId").context("Modrinth project ID is required")
}

fn endpoint(parts: &[&str]) -> Result<Url> {
    let mut url = Url::parse(API)?;
    url.path_segments_mut()
        .expect("fixed API base URL")
        .pop_if_empty()
        .extend(parts.iter().copied());
    Ok(url)
}

fn get(app: &App, url: &Url) -> Result<reqwest::blocking::Response> {
    Ok(app.http.get(url.clone()).header("User-Agent", UA).send()?)
}

fn cached(app: &App, url: Url) -> Result<Arc<Value>> {
    {
        let mut cache = CACHE.lock().unwrap();
        let now = Instant::now();
        cache.retain(|_, (until, _)| *until > now);
        if let Some((_, value)) = cache.get(&url) {
            return Ok(Arc::clone(value));
        }
    }
    let value = Arc::new(get(app, &url)?.error_for_status()?.json()?);
    CACHE
        .lock()
        .unwrap()
        .insert(url, (Instant::now() + TTL, Arc::clone(&value)));
    Ok(value)
}

fn mapped(value: &Value, fields: &[(&str, &str)]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|(from, to)| Some(((*to).to_owned(), value.get(*from)?.clone())))
            .collect(),
    )
}

fn facets(kind: &str, loader: Option<&str>, game_version: Option<&str>) -> Value {
    let mut groups = vec![
        vec![format!("project_type:{kind}")],
        vec![
            "server_side:optional".to_owned(),
            "server_side:required".to_owned(),
        ],
    ];
    if let Some(version) = game_version {
        groups.push(vec![format!("versions:{version}")]);
    }
    if let Some(loader) = loader {
        groups.push(
            validation::loaders(loader)
                .into_iter()
                .map(|name| format!("categories:{name}"))
                .collect(),
        );
    }
    json!(groups)
}

fn array(value: &Value) -> Result<&Vec<Value>> {
    value.as_array().context("Unexpected Modrinth API response")
}

fn supports_server(side: &Value) -> bool {
    matches!(side.as_str(), Some("optional" | "required"))
}

fn matches_server(hit: &Value, target: Option<&str>) -> bool {
    if !supports_server(&hit["server_side"]) {
        return false;
    }
    target.is_none_or(|target| {
        let allowed = validation::loaders(target);
        hit["categories"].as_array().is_some_and(|tags| {
            tags.iter()
                .filter_map(Value::as_str)
                .any(|tag| allowed.contains(&tag))
        })
    })
}

fn search(app: &App, params: &Value) -> Result<Value> {
    let kind = text(params, "projectType").context("Modrinth project type is required")?;
    folder(kind)?;
    let limit = params["limit"]
        .as_f64()
        .unwrap_or(20.0)
        .floor()
        .clamp(1.0, 100.0) as u64;
    let offset = params["offset"].as_f64().unwrap_or(0.0).floor().max(0.0) as u64;
    let sort = text(params, "sort").unwrap_or("relevance");
    let framework = text(params, "framework");
    let loader = match (framework, kind) {
        (Some("Cardboard"), "mod") => Some("fabric"),
        (Some("Cardboard"), "plugin") => Some("cardboard"),
        (Some("Velocity"), _) => Some("velocity"),
        _ => text(params, "loader"),
    };
    let game_version = text(params, "gameVersion");
    let mut url = endpoint(&["search"])?;
    url.query_pairs_mut()
        .append_pair("query", text(params, "query").unwrap_or(""))
        .append_pair("limit", &limit.to_string())
        .append_pair("offset", &offset.to_string())
        .append_pair("index", sort);
    url.query_pairs_mut()
        .append_pair("facets", &facets(kind, loader, game_version).to_string());
    let response = get(app, &url)?;
    let data: Value = response.error_for_status()?.json()?;
    let hits: Vec<_> = array(&data["hits"])?
        .iter()
        .filter(|hit| {
            matches_server(hit, loader)
                && !(params["framework"] == "Cardboard"
                    && matches!(
                        text(hit, "project_id"),
                        Some(
                            crate::runtime::cardboard::CARD
                                | crate::runtime::cardboard::API
                                | crate::runtime::cardboard::COMMON
                        )
                    ))
        })
        .map(|hit| {
            mapped(
                hit,
                &[
                    ("project_id", "projectId"),
                    ("slug", "slug"),
                    ("title", "title"),
                    ("description", "description"),
                    ("icon_url", "iconUrl"),
                    ("categories", "categories"),
                    ("client_side", "clientSide"),
                    ("server_side", "serverSide"),
                    ("downloads", "downloads"),
                    ("follows", "follows"),
                    ("author", "author"),
                    ("date_modified", "dateModified"),
                ],
            )
        })
        .collect();
    Ok(json!({"hits": hits, "totalHits": data["total_hits"]}))
}

fn details(app: &App, id: &str) -> Result<Value> {
    let project = cached(app, endpoint(&["project", id])?)?;
    let mut detail = mapped(
        &project,
        &[
            ("slug", "slug"),
            ("title", "title"),
            ("description", "description"),
            ("body", "body"),
            ("icon_url", "iconUrl"),
            ("downloads", "downloads"),
            ("followers", "followers"),
            ("client_side", "clientSide"),
            ("server_side", "serverSide"),
            ("categories", "categories"),
            ("project_url", "projectUrl"),
            ("source_url", "sourceUrl"),
            ("issues_url", "issuesUrl"),
            ("wiki_url", "wikiUrl"),
        ],
    );
    detail["projectId"] = json!(id);
    detail["gallery"] = Value::Array(
        project["gallery"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|image| {
                mapped(
                    image,
                    &[
                        ("url", "url"),
                        ("title", "title"),
                        ("description", "description"),
                        ("featured", "featured"),
                    ],
                )
            })
            .collect(),
    );
    Ok(detail)
}

fn versions(
    app: &App,
    id: &str,
    loader: Option<&str>,
    game_version: Option<&str>,
) -> Result<Arc<Value>> {
    let mut url = endpoint(&["project", id, "version"])?;
    if let Some(loader) = loader {
        url.query_pairs_mut()
            .append_pair("loaders", &json!(validation::loaders(loader)).to_string());
    }
    if let Some(version) = game_version {
        url.query_pairs_mut()
            .append_pair("game_versions", &json!([version]).to_string());
    }
    let data = cached(app, url)?;
    array(&data)?;
    Ok(data)
}

fn published(v: &Value) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(v["date_published"].as_str()?).ok()
}

fn list_versions(app: &App, id: &str, loader: Option<&str>, game: Option<&str>) -> Result<Value> {
    let data = versions(app, id, loader, game)?;
    let mut versions: Vec<_> = array(&data)?
        .iter()
        .filter(|v| {
            validation::eligible(v, loader, game) && validation::artifact(v, loader).is_some()
        })
        .collect();
    versions.sort_by_cached_key(|v| std::cmp::Reverse(published(v)));
    Ok(Value::Array(
        versions
            .into_iter()
            .map(|v| {
                let mut item = mapped(
                    v,
                    &[
                        ("id", "id"),
                        ("name", "name"),
                        ("version_number", "versionNumber"),
                        ("version_type", "versionType"),
                        ("date_published", "datePublished"),
                    ],
                );
                for (from, to) in [("loaders", "loaders"), ("game_versions", "gameVersions")] {
                    item[to] = v[from]
                        .as_array()
                        .map_or_else(|| json!([]), |values| json!(values));
                }
                let file = validation::artifact(v, loader);
                item["fileName"] = json!(
                    file.and_then(|f| text(f, "filename"))
                        .unwrap_or("No primary file")
                );
                if let Some(size) = file.and_then(|f| f.get("size")) {
                    item["fileSize"] = size.clone();
                }
                item
            })
            .collect(),
    ))
}

fn find_version(
    app: &App,
    id: &str,
    explicit: Option<&str>,
    loader: Option<&str>,
    game: Option<&str>,
) -> Result<Value> {
    ensure!(validation::valid_id(id), "Invalid Modrinth project");
    let data = versions(app, id, loader, game)?;
    array(&data)?
        .iter()
        .filter(|v| {
            v["project_id"] == id
                && explicit.is_none_or(|pin| v["id"] == pin)
                && validation::eligible(v, loader, game)
                && validation::artifact(v, loader).is_some()
        })
        .max_by_key(|v| (v["version_type"] == "release", published(v)))
        .cloned()
        .context("No compatible build for this Minecraft version and loader")
}

fn channel(version: &Value) -> u8 {
    match text(version, "version_type") {
        Some("release") => 0,
        Some("beta") => 1,
        _ => 2,
    }
}

/// Keep explicit builds, including hotfixes absent from the filtered list,
/// until a newer build at least as stable is available for this server.
fn update_candidate<'a>(
    candidates: &'a [Value],
    current: &'a Value,
    loader: &str,
    game: Option<&str>,
) -> Result<&'a Value> {
    let date = published(current).context("Cannot verify the installed build date")?;
    Ok(candidates
        .iter()
        .filter(|v| {
            v["project_id"] == current["project_id"]
                && channel(v) <= channel(current)
                && published(v).is_some_and(|stamp| stamp > date)
                && validation::eligible(v, Some(loader), game)
                && validation::artifact(v, Some(loader)).is_some()
        })
        .max_by_key(|v| published(v))
        .unwrap_or(current))
}

fn find_update(
    app: &App,
    id: &str,
    installed: &str,
    loader: &str,
    game: Option<&str>,
) -> Result<Value> {
    ensure!(
        validation::valid_id(id) && validation::valid_id(installed),
        "Invalid installed project"
    );
    let list = versions(app, id, Some(loader), game)?;
    let builds = array(&list)?;
    let details;
    let current = if let Some(v) = builds.iter().find(|v| v["id"] == installed) {
        v
    } else {
        details = cached(app, endpoint(&["version", installed])?)
            .context("Cannot verify the installed build. Your current files were kept.")?;
        details.as_ref()
    };
    ensure!(
        current["id"] == installed && current["project_id"] == id,
        "Installed build belongs to another project"
    );
    let candidate = update_candidate(builds, current, loader, game)?;
    ensure!(
        validation::eligible(candidate, Some(loader), game)
            && validation::artifact(candidate, Some(loader)).is_some(),
        "No compatible update. Your current files were kept."
    );
    Ok(candidate.clone())
}

fn folder(kind: &str) -> Result<&'static str> {
    match kind {
        "mod" => Ok("mods"),
        "plugin" => Ok("plugins"),
        _ => bail!("Invalid Modrinth project type"),
    }
}

fn filename(raw: &str) -> Result<&str> {
    let name = raw.trim();
    if !name.to_ascii_lowercase().ends_with(".jar")
        || !util::file_name_is_safe(name)
        || matches!(name, "." | "..")
        || name.len() > 255
        || name.contains(['/', '\\'])
    {
        bail!("Invalid Modrinth filename");
    }
    Ok(name)
}

fn file_path(server: &Path, kind: &str, name: &str) -> Result<PathBuf> {
    util::safe_path(server, &format!("{}/{}", folder(kind)?, filename(name)?))
}

fn entry_path(server: &Path, entry: &Value) -> Result<PathBuf> {
    file_path(
        server,
        text(entry, "projectType").context("Missing project type")?,
        text(entry, "fileName").context("Missing installed filename")?,
    )
}

pub(crate) fn manifest(server: &Path) -> Result<(PathBuf, Vec<Value>)> {
    let path = util::safe_path(server, ".catalyst/modrinth.json")?;
    let entries: Vec<Value> = if path.try_exists()? {
        serde_json::from_slice(&transaction::bytes(&path, 8 * 1024 * 1024)?)
            .context("Invalid Modrinth install manifest")?
    } else {
        Vec::new()
    };
    let mut identities = HashSet::new();
    let mut paths = HashSet::new();
    for e in &entries {
        let file = entry_path(server, e)?;
        let key = file.to_string_lossy().to_lowercase();
        ensure!(
            validation::valid_id(project_id(e)?)
                && text(e, "versionId").is_some_and(validation::valid_id)
                && identities.insert((text(e, "projectType"), project_id(e)?))
                && paths.insert(key),
            "Invalid or duplicate install entry"
        );
        ensure!(
            !matches!(
                text(e, "fileName"),
                Some("catalyst-cardboard.jar" | "catalyst-fabric-api.jar" | "catalyst-icommon.jar")
            ),
            "Cannot manage system components in Modrinth"
        );
        validation::references(e, "requires")?;
        validation::references(e, "incompatible")?;
    }
    Ok((path, entries))
}

pub(crate) fn download(app: &App, file: &Value, dest: &Path) -> Result<()> {
    let url = Url::parse(text(file, "url").context("Missing Modrinth download URL")?)?;
    let allowed = |url: &Url| {
        url.scheme() == "https"
            && url.host_str() == Some("cdn.modrinth.com")
            && url.username().is_empty()
            && url.password().is_none()
    };
    anyhow::ensure!(allowed(&url), "Modrinth downloads must use HTTPS");
    let mut response = app.http.get(url).send()?.error_for_status()?;
    anyhow::ensure!(allowed(response.url()), "Modrinth downloads must use HTTPS");
    let expected1 = text(&file["hashes"], "sha1")
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let expected512 = text(&file["hashes"], "sha512")
        .map(str::trim)
        .filter(|s| !s.is_empty());
    anyhow::ensure!(
        expected512.is_some_and(|s| s.len() == 128) || expected1.is_some_and(|s| s.len() == 40),
        "Missing file digest"
    );
    let size = file["size"]
        .as_u64()
        .filter(|n| (1..=134217728).contains(n))
        .context("Invalid JAR size")?;
    let mut count = 0;
    let mut sha1 = expected1.map(|_| Sha1::new());
    let mut sha512 = expected512.map(|_| Sha512::new());
    let mut output = fs::File::create(dest)?;
    let mut buf = [0; 32 * 1024];
    loop {
        let n = response.read(&mut buf)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        anyhow::ensure!(count <= size, "File exceeds declared size");
        let bytes = &buf[..n];
        if let Some(digest) = &mut sha1 {
            digest.update(bytes);
        }
        if let Some(digest) = &mut sha512 {
            digest.update(bytes);
        }
        output.write_all(bytes)?;
    }
    let mismatch = sha1.zip(expected1).is_some_and(|(digest, expected)| {
        !hex::encode(digest.finalize()).eq_ignore_ascii_case(expected)
    }) || sha512.zip(expected512).is_some_and(|(digest, expected)| {
        !hex::encode(digest.finalize()).eq_ignore_ascii_case(expected)
    });
    anyhow::ensure!(
        count == size && !mismatch,
        "Download integrity check failed"
    );
    Ok(())
}

struct Changes<'a> {
    app: &'a App,
    server: &'a Path,
    staging: transaction::Batch,
    state: Value,
    plan: Vec<Value>,
    edges: usize,
    entries: Vec<Value>,
    files: Vec<(PathBuf, Option<PathBuf>)>,
    visiting: HashSet<String>,
}

impl<'a> Changes<'a> {
    fn new(app: &'a App, server: &'a Path, entries: Vec<Value>, state: Value) -> Result<Self> {
        Ok(Self {
            app,
            server,
            staging: transaction::Batch::new(transaction::marker(server)?)?,
            state,
            plan: vec![],
            edges: 0,
            entries,
            files: Vec::new(),
            visiting: HashSet::new(),
        })
    }

    fn stage(&mut self, request: &Value, version: &Value) -> Result<Value> {
        let id = project_id(request)?;
        if !self.visiting.insert(id.to_owned()) {
            bail!("Circular Modrinth dependency detected for {id}");
        }
        ensure!(
            self.visiting.len() <= 32 && self.plan.len() < 128,
            "Modrinth dependency graph limit exceeded"
        );
        let kind = text(request, "projectType").context("Missing content type")?;
        let loader = text(request, "loader");
        let game = text(request, "gameVersion");
        ensure!(
            !validation::managed(id, &self.state),
            "System component managed by Cardboard settings"
        );
        let meta = details(self.app, id)?;
        ensure!(
            supports_server(&meta["serverSide"]),
            "Server support is not confirmed for {}",
            text(&meta, "title").unwrap_or(id)
        );
        let mut refs = json!({"requires":[],"incompatible":[]});
        for dep in version["dependencies"].as_array().into_iter().flatten() {
            self.edges += 1;
            ensure!(self.edges <= 1024, "Too many dependencies");
            let key = match text(dep, "dependency_type") {
                Some("required") => "requires",
                Some("incompatible") => "incompatible",
                _ => continue,
            };
            let pin = text(dep, "version_id");
            ensure!(
                pin.is_none_or(validation::valid_id),
                "Invalid dependency version"
            );
            let exact = if let Some(pin) = pin {
                Some(cached(self.app, endpoint(&["version", pin])?)?)
            } else {
                None
            };
            let dep_id = text(dep, "project_id")
                .or_else(|| text(exact.as_deref()?, "project_id"))
                .context("Missing dependency ID")?;
            ensure!(
                validation::valid_id(dep_id)
                    && exact
                        .as_ref()
                        .is_none_or(|v| v["id"] == pin.unwrap() && v["project_id"] == dep_id),
                "Incorrect dependency metadata"
            );
            refs[key]
                .as_array_mut()
                .unwrap()
                .push(json!({"projectId":dep_id,"versionId":pin}));
            if key == "incompatible" || validation::managed(dep_id, &self.state) {
                continue;
            }
            if let Some(entry) = self
                .entries
                .iter()
                .find(|e| e["projectId"] == dep_id && e["projectType"] == kind)
            {
                let path = entry_path(self.server, entry)?;
                if path.is_file()
                    || self
                        .files
                        .iter()
                        .any(|(target, stage)| *target == path && stage.is_some())
                {
                    ensure!(
                        pin.is_none_or(|p| entry["versionId"] == p),
                        "Incompatible installed dependency {dep_id}"
                    );
                    continue;
                }
            }
            let dep_version = find_version(self.app, dep_id, pin, loader, game)?;
            let dep_request =
                json!({"projectId":dep_id,"projectType":kind,"loader":loader,"gameVersion":game});
            self.stage(&dep_request, &dep_version)?;
        }
        let file = validation::artifact(version, loader)
            .context("No unambiguous JAR for this platform")?;
        let name = filename(text(file, "filename").context("Missing Modrinth filename")?)?;
        let target = file_path(
            self.server,
            text(request, "projectType").context("Missing project type")?,
            name,
        )?;
        for entry in &self.entries {
            if (text(entry, "projectId") != Some(id) || entry["projectType"] != kind)
                && entry_path(self.server, entry).is_ok_and(|path| same_path(&path, &target))
            {
                bail!("Another tracked project already uses {name}");
            }
        }
        let index = self
            .entries
            .iter()
            .position(|entry| text(entry, "projectId") == Some(id) && entry["projectType"] == kind);
        ensure!(
            !matches!(
                name.to_lowercase().as_str(),
                "catalyst-cardboard.jar" | "catalyst-fabric-api.jar" | "catalyst-icommon.jar"
            ),
            "Reserved file name"
        );
        ensure!(
            !target.try_exists()?
                || index.is_some_and(|i| entry_path(self.server, &self.entries[i])
                    .is_ok_and(|p| same_path(&p, &target))),
            "An unmanaged file already uses {name}"
        );
        if let Some(i) = index {
            let old = entry_path(self.server, &self.entries[i])?;
            if !same_path(&old, &target) {
                self.files.push((old, None));
            }
        }
        let staged = self
            .staging
            .dir()
            .join(format!("download-{}", self.files.len()));
        download(self.app, file, &staged)?;
        self.plan.push(json!({"projectId":id,"versionId":version["id"],"name":meta["title"],"fileName":name,"hash":file["hashes"],"size":file["size"]}));
        self.files.push((target, Some(staged)));
        let mut entry = mapped(
            request,
            &[
                ("projectId", "projectId"),
                ("projectType", "projectType"),
                ("slug", "slug"),
                ("iconUrl", "iconUrl"),
                ("loader", "loader"),
                ("gameVersion", "gameVersion"),
            ],
        );
        entry["versionId"] = json!(text(version, "id").context("Missing Modrinth version ID")?);
        entry["fileName"] = json!(name);
        for key in ["title", "slug", "iconUrl"] {
            entry[key] = meta[key].clone();
        }
        for key in ["requires", "incompatible"] {
            entry[key] = refs[key].take();
        }
        entry["installedAt"] = json!(util::now());
        if let Some(index) = index {
            self.entries[index] = entry.clone();
        } else {
            self.entries.push(entry.clone());
        }
        self.visiting.remove(id);
        Ok(entry)
    }

    fn validate(&self, record: &Value, kind: &str) -> Result<Vec<String>> {
        let systems = self.state["systems"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut active = vec![];
        for entry in &self.entries {
            let path = entry_path(self.server, entry)?;
            if path.is_file()
                || self
                    .files
                    .iter()
                    .any(|(target, stage)| *target == path && stage.is_some())
            {
                active.push(entry.clone());
            }
        }
        validation::constraints(&active, systems)?;
        validation::check(self.server, record, kind, &self.state, &self.files)
    }
    fn commit(mut self, manifest: PathBuf) -> Result<()> {
        for (file, next) in self.files {
            self.staging.file(file, next)?;
        }
        self.staging
            .put(manifest, serde_json::to_vec_pretty(&self.entries)?)?;
        let _guard = COMMIT_LOCK.lock().unwrap();
        self.staging.commit(|| Ok(()))
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    a == b
        || cfg!(windows)
            && a.to_string_lossy()
                .eq_ignore_ascii_case(&b.to_string_lossy())
}

fn install(
    app: &App,
    server: &Path,
    record: &Value,
    request: &Value,
    action: &str,
) -> Result<Value> {
    let id = project_id(request)?;
    let (path, entries) = manifest(server)?;
    let update = action == "updateModrinthInstall";
    let existing = entries.iter().find(|e| {
        e["projectId"] == id
            && (request["projectType"].is_null() || e["projectType"] == request["projectType"])
    });
    let kind = if update {
        text(existing.context("Not installed")?, "projectType")
    } else {
        text(request, "projectType")
    }
    .context("Unknown content type")?;
    let (loader, game) = validation::target(
        record,
        kind,
        text(record, "version").context("Invalid Minecraft version")?,
    )?;
    let version = if update {
        let installed = existing
            .and_then(|e| text(e, "versionId"))
            .context("Missing version ID")?;
        find_update(app, id, installed, loader, game)?
    } else {
        find_version(app, id, text(request, "versionId"), Some(loader), game)?
    };
    if let Some(existing) = existing
        && entry_path(server, existing)?.is_file()
    {
        ensure!(update, "Project already installed");
        if version["id"] == existing["versionId"] {
            return Ok(json!({"success":true,"updated":false,"entry":existing}));
        }
    }
    let payload = json!({"projectId":id,"projectType":kind,"loader":loader,"gameVersion":game});
    let state = validation::systems(server, record)?;
    let mut changes = Changes::new(app, server, entries.clone(), state)?;
    let entry = changes.stage(&payload, &version)?;
    let warnings = changes.validate(record, kind)?;
    let mut plan = json!({"files":changes.plan,"warnings":warnings});
    let key = hex::encode(sha2::Sha256::digest(serde_json::to_vec(&json!([
        plan,
        entries,
        changes.state
    ]))?));
    if action == "previewModrinthInstall" {
        plan["success"] = json!(true);
        plan["token"] = json!(key);
        return Ok(plan);
    }
    ensure!(
        request["token"].is_null() || request["token"] == key,
        "Installation changed. Review the build again."
    );
    changes.commit(path)?;
    Ok(json!({"success":true,"updated":update,"entry":entry,"warnings":warnings}))
}

fn remove(app: &App, server: &Path, record: &Value, id: &str, kind: Option<&str>) -> Result<Value> {
    let (path, mut entries) = manifest(server)?;
    let indices: Vec<_> = entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e["projectId"] == id && kind.is_none_or(|k| e["projectType"] == k))
        .map(|(i, _)| i)
        .collect();
    if indices.is_empty() {
        return Ok(json!({"success":true}));
    }
    ensure!(indices.len() == 1, "Select the content type to remove");
    let removed = entries.remove(indices[0]);
    let target = entry_path(server, &removed)?;
    let state = validation::systems(server, record)?;
    ensure!(
        !validation::managed(id, &state),
        "Protected Cardboard component"
    );
    let mut changes = Changes::new(app, server, entries, state)?;
    changes.files.push((target, None));
    changes.validate(
        record,
        text(&removed, "projectType").context("Missing content type")?,
    )?;
    changes.commit(path)?;
    Ok(json!({"success":true}))
}

pub fn call(app: &Arc<App>, action: &str, args: &Value) -> Result<Value> {
    match action {
        "searchModrinth" => search(app, &args[0]),
        "getModrinthProject" => details(app, util::arg(args, 0)?),
        "listModrinthVersions" => list_versions(
            app,
            util::arg(args, 0)?,
            args[1].as_str().filter(|s| !s.is_empty()),
            args[2].as_str().filter(|s| !s.is_empty()),
        ),
        "listModrinthInstalls" => {
            let _guard = COMMIT_LOCK.lock().unwrap();
            let id = util::arg(args, 0)?;
            let kind = util::arg(args, 1)?;
            let Ok(server) = app.server_path(id) else {
                return Ok(json!([]));
            };
            let (_, mut entries) = manifest(&server)?;
            entries.retain(|entry| {
                text(entry, "projectType") == Some(kind)
                    && entry_path(&server, entry).is_ok_and(|path| path.is_file())
            });
            Ok(Value::Array(entries))
        }
        "previewModrinthInstall"
        | "installModrinthProject"
        | "updateModrinthInstall"
        | "removeModrinthInstall" => {
            let update = action == "updateModrinthInstall";
            let result = (|| {
                let id = util::arg(args, 0)?;
                let _operation = transaction::offline(app, id)?;
                let server = app.server_path(id)?;
                let record = app.server(id)?;
                if action == "removeModrinthInstall" {
                    remove(app, &server, &record, util::arg(args, 1)?, args[2].as_str())
                } else {
                    install(app, &server, &record, &args[1], action)
                }
            })();
            Ok(result.unwrap_or_else(|error| {
                let mut value = json!({"success": false, "error": format!("{error:#}")});
                if update {
                    value["updated"] = json!(false);
                }
                value
            }))
        }
        _ => bail!("Unknown Modrinth command: {action}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_update_keeps_the_release_channel_and_respects_newer_hotfixes() -> Result<()> {
        let build = |channel: &str, day: u8, target: &str| {
            json!({
                "project_id":"test", "version_type":channel, "date_published":format!("2026-01-{day:02}T00:00:00Z"),
                "loaders":[target],"game_versions":["26.4"],"files":[{"filename":"plugin.jar","primary":true}]
            })
        };
        let latest = build("release", 5, "paper");
        let choices = [
            latest.clone(),
            build("beta", 7, "paper"),
            build("alpha", 9, "paper"),
            build("release", 10, "velocity"),
        ];
        let hotfix = build("release", 6, "spigot");
        assert_eq!(
            update_candidate(&choices, &hotfix, "cardboard", Some("26.4"))?,
            &hotfix
        );
        assert_eq!(
            update_candidate(
                &choices,
                &build("release", 1, "paper"),
                "paper",
                Some("26.4")
            )?,
            &latest
        );
        assert_eq!(
            update_candidate(&choices, &build("beta", 1, "paper"), "paper", Some("26.4"))?,
            &choices[1]
        );
        Ok(())
    }
    #[test]
    fn require_confirmed_server_support_and_the_requested_platform() {
        for side in [
            Value::Null,
            json!("unknown"),
            json!("unsupported"),
            json!(true),
        ] {
            assert!(!supports_server(&side));
            assert!(!matches_server(
                &json!({"server_side":side,"categories":["fabric"]}),
                None
            ));
        }
        let hit = json!({"server_side":"optional","client_side":"required","categories":["fabric","quilt"]});
        assert!(matches_server(&hit, Some("fabric")));
        assert!(!matches_server(&hit, Some("cardboard")));
        let plugin = json!({"server_side":"required","categories":["spigot"]});
        assert!(matches_server(&plugin, Some("cardboard")));
        assert!(!matches_server(&plugin, Some("velocity")));
        assert!(!matches_server(
            &json!({"server_side":"optional"}),
            Some("fabric")
        ));
    }
    #[test]
    fn keeps_search_facets_in_separate_and_groups() {
        assert_eq!(
            facets("plugin", Some("paper"), Some("1.21")),
            json!([
                ["project_type:plugin"],
                ["server_side:optional", "server_side:required"],
                ["versions:1.21"],
                ["categories:paper", "categories:spigot", "categories:bukkit"]
            ])
        );
    }

    #[test]
    fn places_files_by_kind_and_rejects_names_that_escape_or_alias() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path();
        for (kind, directory) in [("plugin", "plugins"), ("mod", "mods")] {
            let actual = file_path(path, kind, " demo.jar ")?;
            assert_eq!(actual, path.join(directory).join("demo.jar"));
        }
        for unsafe_name in [
            "../escape.jar",
            "..\\escape.jar",
            "C:escape.jar",
            "file.jar:stream",
            "NUL.jar",
            ".",
            "..",
        ] {
            assert!(
                file_path(path, "plugin", unsafe_name).is_err(),
                "{unsafe_name}"
            );
        }
        Ok(())
    }
}
