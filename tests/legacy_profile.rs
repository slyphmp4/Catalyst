use anyhow::{Result, ensure};
use catalyst::App;
use serde_json::json;
use std::fs;

#[test]
fn desktop_profile_keeps_custom_launchers_content_dependencies_and_worlds() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let mut records = vec![];
    let servers = [
        (
            "hybrid",
            "Мир survival",
            "Cardboard",
            "26.4",
            "fabric-server-launch.jar",
        ),
        (
            "mods",
            "Лобби",
            "Fabric",
            "26.2",
            "fabric-server-mc.26.2-loader.0.20.1-launcher.1.1.1.jar",
        ),
        ("gateway", "Gateway", "Velocity", "3.5.1", "velocity.jar"),
        ("paper", "Paper", "Paper", "26.4", "server.jar"),
        ("purpur", "Creative", "Purpur", "1.21.1", "server.jar"),
        ("vanilla", "Vanilla", "Vanilla", "1.20.1", "server.jar"),
    ];
    for (id, name, framework, version, jar) in servers {
        let path = home.join("servers").join(name);
        fs::create_dir_all(path.join("world/region"))?;
        fs::write(path.join("world/region/r.0.0.mca"), [8, 0, 9, 255])?;
        fs::write(path.join("start.bat"), "@echo my custom startup script")?;
        fs::write(path.join(jar), b"dummy, never launch")?;
        fs::write(
            path.join("server.properties"),
            "motd=before\nserver-port=25581\nonline-mode=true\n",
        )?;
        fs::write(path.join("eula.txt"), "eula=false\n")?;
        records.push(json!({"id":id,"name":name,"framework":framework,"version":version,"ramMB":2048,
            "serverPath":path,"status":"Offline","players":"0/20","jarFile":jar,"analyticsEnabled":framework=="Cardboard",
            "createdAt":"2026-12-20T09:00:00Z","priority":"normal","useNgrok":false,"backupConfig":{"enabled":true,"intervalHours":5},
            "unknownSavedField":{"keep":true}}));
    }
    let hybrid = home.join("servers/Мир survival");
    fs::create_dir_all(hybrid.join(".catalyst"))?;
    fs::create_dir_all(hybrid.join("mods"))?;
    fs::create_dir_all(hybrid.join("plugins"))?;
    let stack = json!({"game":"26.4","loader":"0.20.1","installer":"1.1.1","info":{"version":"26.4.3","source":"fork","api":"0.170.1+26.4.1"},"systems":[{"projectId":"P7dR8mSH","versionId":"API103"},{"projectId":"SVKv1SZo","versionId":"bundled"}]});
    fs::write(hybrid.join(".catalyst/cardboard.json"), stack.to_string())?;
    let installs = json!([
        {"projectId":"gvQqBUqZ","versionId":"test1","fileName":"lithium.jar","projectType":"mod","requires":[{"projectId":"P7dR8mSH","versionId":null}]},
        {"projectId":"Vebnzrzj","versionId":"test2","fileName":"permissions.jar","projectType":"plugin","requires":[]}
    ]);
    fs::write(hybrid.join(".catalyst/modrinth.json"), installs.to_string())?;
    fs::write(hybrid.join("mods/lithium.jar"), "dummy")?;
    fs::write(hybrid.join("plugins/permissions.jar"), "dummy")?;
    fs::write(home.join("preferences.json"), r#"{"askBeforeClose":false}"#)?;
    fs::write(home.join("servers.json"), serde_json::to_string(&records)?)?;
    let app = App::new(home)?;
    app.call("refreshServerStatuses", &json!([]))?;
    assert_eq!(app.servers()?.len(), 6);
    assert_eq!(
        app.call("getAppPreferences", &json!([]))?["askBeforeClose"],
        false
    );
    assert_eq!(app.server("mods")?["fabricLoaderVersion"], "0.20.1");
    assert_eq!(app.server("gateway")?["eulaAccepted"], true);
    for id in ["mods", "paper", "purpur", "hybrid", "vanilla"] {
        assert_eq!(app.server(id)?["eulaAccepted"], false);
    }
    assert_eq!(app.server("hybrid")?["cardboard"]["version"], "26.4.3");
    let archive = home.join("export.zip");
    let exported = app.call("exportServer", &json!(["hybrid", archive]))?;
    ensure!(exported["success"] == true, "{exported}");
    let imported = app.call("importServer", &json!([archive, "Копия"]))?;
    ensure!(imported["success"] == true, "{imported}");
    let copy_id = imported["server"]["id"].as_str().unwrap();
    let copy = app.server(copy_id)?;
    assert_eq!(copy["cardboard"]["source"], "fork");
    assert_eq!(copy["jarFile"], "fabric-server-launch.jar");
    for id in ["hybrid", copy_id] {
        assert_eq!(
            app.call("listModrinthInstalls", &json!([id, "mod"]))?[0],
            installs[0]
        );
        assert_eq!(
            app.call("listModrinthInstalls", &json!([id, "plugin"]))?[0],
            installs[1]
        );
    }
    let backup = app.call("createBackup", &json!(["hybrid", "Migration"]))?;
    ensure!(backup["success"] == true, "{backup}");
    fs::write(hybrid.join("world/region/r.0.0.mca"), [1, 2, 3])?;
    fs::remove_file(hybrid.join(".catalyst/cardboard.json"))?;
    let restored = app.call(
        "restoreBackup",
        &json!(["hybrid", backup["backup"]["filename"]]),
    )?;
    ensure!(restored["success"] == true, "{restored}");
    app.shutdown();
    let fresh = App::new(home)?;
    assert_eq!(fresh.servers()?.len(), 7);
    assert_eq!(fresh.server("hybrid")?["cardboard"]["version"], "26.4.3");
    let history = fresh.call("getBackups", &json!(["hybrid"]))?;
    assert_eq!(history.as_array().unwrap().len(), 2);
    for (id, name, framework, version, jar) in servers {
        let current = fresh.server(id)?;
        assert_eq!(current["name"], name);
        assert_eq!(current["framework"], framework);
        assert_eq!(current["version"], version);
        assert_eq!(current["jarFile"], jar);
        assert_eq!(current["useNgrok"], false);
        assert_eq!(current["backupConfig"]["intervalHours"], 5);
        assert_eq!(current["unknownSavedField"]["keep"], true);
        let path = fresh.server_path(id)?;
        assert_eq!(
            fs::read(path.join("world/region/r.0.0.mca"))?,
            [8, 0, 9, 255]
        );
        assert_eq!(
            fs::read_to_string(path.join("start.bat"))?,
            "@echo my custom startup script"
        );
    }
    fresh.shutdown();
    Ok(())
}
