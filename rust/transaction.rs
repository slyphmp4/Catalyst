//! Keep recovery files outside the editable world until the final write succeeds.
use crate::{App, util};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub fn marker(root: &Path) -> Result<PathBuf> {
    let name = root
        .file_name()
        .and_then(|n| n.to_str())
        .context("Invalid server folder")?;
    let key = hex::encode(Sha256::digest(name.to_lowercase().as_bytes()));
    Ok(root.with_file_name(format!(".catalyst-restore-pending-{key}.json")))
}
pub fn ready(root: &Path) -> Result<()> {
    ensure!(
        root.is_dir() && !crate::store::is_link(&fs::symlink_metadata(root)?),
        "Invalid server directory"
    );
    let path = marker(root)?;
    ensure!(
        !path.try_exists()?,
        "Unfinished operation. Inspect recovery data at {}",
        path.display()
    );
    Ok(())
}
pub fn offline<'a>(app: &'a App, id: &'a str) -> Result<crate::backups::Operation<'a>> {
    let guard = app.backups.begin_start(id)?;
    ensure!(
        !app.runtime.is_running(id),
        "Stop the server before making this change"
    );
    ready(&app.server_path(id)?)?;
    Ok(guard)
}
pub fn bytes(path: &Path, max: u64) -> Result<Vec<u8>> {
    let m = fs::symlink_metadata(path)?;
    ensure!(
        m.is_file() && !crate::store::is_link(&m) && m.len() <= max,
        "Invalid file or size at {}",
        path.display()
    );
    Ok(fs::read(path)?)
}
pub fn text(root: &Path, rel: &str) -> Result<String> {
    let file = util::safe_path(root, rel)?;
    if !file.try_exists()? {
        return Ok(String::new());
    }
    Ok(String::from_utf8(bytes(&file, 2 * 1024 * 1024)?)?)
}

pub struct Batch {
    dir: tempfile::TempDir,
    marker: PathBuf,
    entries: Vec<(PathBuf, Option<PathBuf>)>,
}
impl Batch {
    pub fn new(marker: PathBuf) -> Result<Self> {
        ensure!(
            !marker.try_exists()?,
            "Unfinished operation at {}",
            marker.display()
        );
        let dir = tempfile::Builder::new()
            .prefix(".catalyst-stage-")
            .tempdir_in(marker.parent().context("Missing staging folder")?)?;
        Ok(Self {
            dir,
            marker,
            entries: vec![],
        })
    }
    pub fn dir(&self) -> &Path {
        self.dir.path()
    }
    pub fn file(&mut self, path: PathBuf, next: Option<PathBuf>) -> Result<()> {
        ensure!(
            !self.entries.iter().any(|(p, _)| p == &path),
            "Duplicate file in transaction"
        );
        if path.try_exists()? {
            let m = fs::symlink_metadata(&path)?;
            ensure!(
                m.is_file() && !crate::store::is_link(&m),
                "Invalid file at {}",
                path.display()
            );
        }
        self.entries.push((path, next));
        Ok(())
    }
    pub fn put(&mut self, path: PathBuf, data: impl AsRef<[u8]>) -> Result<()> {
        let file = self.dir.path().join(format!("new-{}", self.entries.len()));
        let mut f = fs::File::create_new(&file)?;
        f.write_all(data.as_ref())?;
        f.sync_all()?;
        self.file(path, Some(file))
    }
    pub fn commit(self, after: impl FnOnce() -> Result<()>) -> Result<()> {
        let mut marker = fs::File::create_new(&self.marker)?;
        let dir = self.dir.keep();
        serde_json::to_writer(
            &mut marker,
            &serde_json::json!({"version":1,"recoveryPath":dir,"changes":self.entries}),
        )?;
        marker.sync_all()?;
        drop(marker);
        let mut applied = vec![];
        let result = (|| -> Result<()> {
            for (i, (dest, src)) in self.entries.iter().enumerate() {
                fs::create_dir_all(dest.parent().context("Missing file parent")?)?;
                let prev = dir.join(format!("old-{i}"));
                if dest.try_exists()? {
                    fs::rename(dest, &prev)?;
                }
                applied.push((dest, prev));
                if let Some(src) = src {
                    fs::rename(src, dest)?;
                }
            }
            after()
        })();
        if let Err(error) = result {
            for (dest, prev) in applied.into_iter().rev() {
                if dest.try_exists()? {
                    fs::remove_file(dest)?;
                }
                if prev.try_exists()?
                    && let Err(why) = fs::rename(prev, dest)
                {
                    bail!("{error:#}. Recovery required in {} ({why})", dir.display())
                }
            }
            fs::remove_file(self.marker)?;
            let _ = fs::remove_dir_all(dir);
            return Err(error);
        }
        fs::remove_file(self.marker)?;
        let _ = fs::remove_dir_all(dir);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollback_after_partial_publish() -> Result<()> {
        let d = tempfile::tempdir()?;
        let root = d.path().join("game");
        fs::create_dir(&root)?;
        let original = root.join("old");
        fs::write(&original, "old")?;
        let mut batch = Batch::new(marker(&root)?)?;
        batch.put(original.clone(), "new")?;
        batch.file(root.join("next"), Some(root.join("missing")))?;
        assert!(batch.commit(|| Ok(())).is_err());
        assert_eq!(fs::read_to_string(original)?, "old");
        ready(&root)?;
        fs::write(marker(&root)?, "interrupted")?;
        assert!(ready(&root).is_err());
        Ok(())
    }
}
