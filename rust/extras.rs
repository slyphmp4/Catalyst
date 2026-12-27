mod assistant;

use crate::{App, util};
use anyhow::{Result, bail};
use serde_json::{Value, json};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    path::Path,
    sync::Arc,
};

const PREFERENCES: &str = "preferences.json";
const ANALYTICS_JAR: &str = "plugins/CatalystAnalytics.jar";
const ANALYTICS_DATA: &str = "plugins/CatalystAnalytics/data/analytics.json";

pub fn call(app: &Arc<App>, action: &str, args: &Value) -> Result<Value> {
    match action {
        "getAppPreferences" => Ok(json!({ "askBeforeClose": ask_before_close(app) })),
        "updateAppPreferences" => {
            let _guard = app
                .store
                .lock()
                .map_err(|_| anyhow::anyhow!("Store lock poisoned"))?;
            let ask = args[0].get("askBeforeClose").map_or_else(
                || ask_before_close(app),
                |value| value.as_bool().unwrap_or(true),
            );
            let preferences = json!({ "askBeforeClose": ask });
            util::write_json(&app.root.join(PREFERENCES), &preferences)?;
            Ok(preferences)
        }
        "getAiAssistantSettings" => Ok(assistant::get_settings(app)),
        "updateAiAssistantSettings" => assistant::update_settings(app, &args[0]),
        "sendAiAssistantMessage" => Ok(assistant::chat(app, &args[0])),
        "applyAiAssistantAction" => Ok(assistant::apply(app, &args[0])),
        "getAnalyticsData" => Ok(analytics_data(app, util::arg(args, 0)?, args[1].as_str())),
        _ => bail!("Unknown extras action: {action}"),
    }
}

pub fn ask_before_close(app: &App) -> bool {
    util::read_json(&app.root.join(PREFERENCES))
        .ok()
        .and_then(|preferences| preferences["askBeforeClose"].as_bool())
        .unwrap_or(true)
}

pub fn install_analytics(server_path: &Path) -> Result<()> {
    let dest = util::safe_path(server_path, ANALYTICS_JAR)?;
    let dir = dest
        .parent()
        .expect("analytics JAR has a plugins directory");
    fs::create_dir_all(dir)?;
    let mut temporary = tempfile::NamedTempFile::new_in(dir)?;
    temporary.write_all(include_bytes!("../resources/plugins/CatalystAnalytics.jar"))?;
    temporary.persist(dest)?;
    Ok(())
}

pub fn uninstall_analytics(server_path: &Path) -> Result<()> {
    let jar = util::safe_path(server_path, ANALYTICS_JAR)?;
    match fs::remove_file(jar) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

const MAX_ANALYTICS: u64 = 64 * 1024 * 1024;
fn revision(meta: &fs::Metadata) -> Result<String> {
    anyhow::ensure!(
        meta.is_file() && !crate::store::is_link(meta) && meta.len() <= MAX_ANALYTICS,
        "Invalid analytics file or size"
    );
    let modified = meta
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        anyhow::ensure!(meta.nlink() == 1, "Linked analytics file");
        Ok(format!(
            "{}-{}-{modified}-{}-{}-{}",
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec(),
            meta.len()
        ))
    }
    #[cfg(not(unix))]
    {
        Ok(format!(
            "{modified}-{}-{:?}",
            meta.len(),
            meta.created().ok()
        ))
    }
}

fn read_snapshot(path: &Path, previous: Option<&str>) -> Result<Value> {
    let initial = fs::symlink_metadata(path)?;
    let rev = revision(&initial)?;
    if previous == Some(&rev) {
        return Ok(json!({"success":true,"unchanged":true}));
    }
    let file = fs::File::open(path)?;
    anyhow::ensure!(revision(&file.metadata()?)? == rev, "Analytics changed");
    let mut raw = Vec::with_capacity(initial.len() as usize);
    file.take(initial.len() + 1).read_to_end(&mut raw)?;
    anyhow::ensure!(
        raw.len() as u64 == initial.len() && revision(&fs::symlink_metadata(path)?)? == rev,
        "Analytics changed during read"
    );
    let mut result = json!({"success":true,"revision":rev});
    result["data"] = serde_json::from_slice(&raw)?;
    Ok(result)
}
fn analytics_data(app: &App, id: &str, previous: Option<&str>) -> Value {
    let Ok(root) = app.server_path(id) else {
        return failure("Server not found");
    };
    let Ok(path) = util::safe_path(&root, ANALYTICS_DATA) else {
        return failure("Failed to read analytics data");
    };
    match read_snapshot(&path, previous) {
        Ok(data) => data,
        Err(e)
            if e.downcast_ref::<std::io::Error>()
                .is_some_and(|io| io.kind() == ErrorKind::NotFound) =>
        {
            failure("no-data")
        }
        Err(_) => failure("Failed to read analytics data"),
    }
}

fn failure(error: impl AsRef<str>) -> Value {
    json!({ "success": false, "error": error.as_ref() })
}

#[cfg(test)]
mod analytics_tests {
    use super::*;
    #[test]
    fn stable_snapshots_skip_reparsing_and_oversize_files_are_rejected() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("analytics.json");
        fs::write(&path, br#"{"overview":{}}"#)?;
        let first = read_snapshot(&path, None)?;
        assert!(first["data"]["overview"].is_object());
        assert_eq!(
            read_snapshot(&path, first["revision"].as_str())?["unchanged"],
            true
        );
        fs::write(&path, br#"{"overview":{"online":1}}"#)?;
        assert_eq!(
            read_snapshot(&path, first["revision"].as_str())?["data"]["overview"]["online"],
            1
        );
        fs::File::create(&path)?.set_len(MAX_ANALYTICS + 1)?;
        assert!(read_snapshot(&path, None).is_err());
        Ok(())
    }
}
