use anyhow::{Context, Result, ensure};
use catalyst::App;
use serde_json::{Value, json};
use std::{
    fs,
    time::{Duration, Instant},
};
// CI obtains the public release list once. No API credentials reach the
// application or the downloaded JVM and server processes.
fn cardboard_app(root: &std::path::Path) -> Result<std::sync::Arc<App>> {
    if let Some(list) = std::env::var_os("CATALYST_TEST_RELEASES") {
        fs::create_dir_all(root.join("cache"))?;
        fs::copy(list, root.join("cache/cardboard-releases.json"))?;
    }
    App::new(root)
}
fn success(data: Value) -> Result<Value> {
    ensure!(data["success"] == true, "{data}");
    Ok(data)
}
#[test]
#[ignore = "Live PaperMC and local Java 21"]
fn velocity_proxy() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = App::new(dir.path())?;
    let stable = app.call("listMinecraftVersions", &json!(["Velocity"]))?;
    assert!(
        stable
            .as_array()
            .unwrap()
            .iter()
            .all(|v| !v.as_str().unwrap().contains("SNAPSHOT"))
    );
    let data = success(app.call(
        "createServer",
        &json!([{"name":"Local Proxy","framework":"Velocity","version":"3.5.1","ramMB":512}]),
    )?)?;
    let id = data["server"]["id"].as_str().unwrap();
    let mut props = app.call("getServerProperties", &json!([id]))?;
    let fields = props
        .as_array_mut()
        .context("Missing Velocity properties")?;
    let addr = fields
        .iter()
        .find(|r| r["key"] == "bind")
        .and_then(|r| r["value"].as_str())
        .context("Missing Velocity address")?
        .to_owned();
    ensure!(addr.starts_with("127.0.0.1:"), "Invalid proxy bind");
    fields
        .iter_mut()
        .find(|r| r["key"] == "motd")
        .context("Missing MOTD")?["value"] = json!("Gateway Test");
    success(app.call("saveServerProperties", &json!([id, props]))?)?;
    let test = (|| -> Result<()> {
        for action in ["startServer", "restartServer"] {
            success(app.call(action, &json!([id]))?)?;
            let deadline = Instant::now() + Duration::from_secs(60);
            let mut connected = false;
            loop {
                std::thread::sleep(Duration::from_millis(450));
                let status = app.server(id)?["status"].clone();
                if status == "Online" && !connected {
                    drop(std::net::TcpStream::connect(&addr)?);
                    connected = true;
                    if action == "restartServer" {
                        success(app.call("sendCommand", &json!([id, "glist"]))?)?;
                    }
                }
                let stats = app.call("getServerStats", &json!([id]))?;
                if connected
                    && stats["playersKnown"] == true
                    && stats["processMemoryMB"].as_u64().unwrap_or_default() > 0
                {
                    ensure!(
                        stats["tps"].is_null() && stats["playerCount"] == 0,
                        "Invalid proxy telemetry"
                    );
                    eprintln!("{action} verified Velocity glist and process RAM on {addr}");
                    break;
                }
                ensure!(
                    status != "Offline" && Instant::now() < deadline,
                    "Velocity {action} failed, status {status}, stats {stats}"
                );
            }
        }
        Ok(())
    })();
    app.shutdown();
    test?;
    ensure!(
        app.server(id)?["status"] == "Offline",
        "Shutdown did not complete"
    );
    Ok(())
}
#[test]
#[ignore = "Live GitHub, Modrinth, Fabric and Adoptium"]
fn cardboard_stack() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = cardboard_app(dir.path())?;
    let available = app.call("listMinecraftVersions", &json!(["Cardboard"]))?;
    eprintln!("Verified catalog {available}");
    for game in ["26.2", "26.3", "26.4"] {
        ensure!(
            available.as_array().unwrap().iter().any(|v| v == game),
            "Missing {game}"
        );
    }
    let data = success(app.call(
        "createServer",
        &json!([{"name":"Temporary Hybrid","framework":"Cardboard","version":"26.4","ramMB":2048}]),
    )?)?;
    let id = data["server"]["id"].as_str().unwrap();
    let root = app.server_path(id)?;
    let record = app.server(id)?;
    assert_eq!(record["cardboard"]["source"], "fork");
    eprintln!("Verified stack {}", record["cardboard"]);
    assert!(root.join("mods/catalyst-cardboard.jar").is_file() && root.join("plugins").is_dir());
    assert_eq!(
        success(app.call("applyCardboard", &json!([id, "update"]))?)?["updated"],
        false
    );
    fs::write(root.join("mods/catalyst-fabric-api.jar"), b"changed")?;
    assert!(app.call("applyCardboard", &json!([id, "update"])).is_err());
    Ok(())
}

fn fixture(app: &App, id: &str, framework: &str) -> Result<std::path::PathBuf> {
    let root = app.root().join("servers").join(id);
    fs::create_dir_all(&root)?;
    app.insert_server(json!({"id":id,"name":"Survival","framework":framework,"version":if framework=="Velocity"{"3.5.1"}else{"26.2"},"status":"Offline","serverPath":root,"useNgrok":true,"ngrokUrl":"old.invalid:30123","ramMB":2048}))?;
    Ok(root)
}
#[test]
fn velocity_properties_reject_invalid_values_and_keep_unsupported_options() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = App::new(dir.path())?;
    let root = fixture(&app, "proxy", "Velocity")?;
    let file = root.join("velocity.toml");
    let source = "bind='127.0.0.1:25577'\nping-passthrough='DISABLED'\n[advanced]\nread-timeout=5000\ncustom-setting='private'\n[packet-limiter]\ninterval=1\n";
    fs::write(&file, source)?;
    let props = app.call("getServerProperties", &json!(["proxy"]))?;
    assert!(!props.to_string().contains("private"));
    for (key, value) in [
        ("advanced.read-timeout", "-1"),
        ("ping-passthrough", "anything"),
        ("packet-limiter.interval", "0"),
        ("advanced.custom-setting", "edited"),
    ] {
        let edits = json!([props[0],{"key":key,"value":value}]);
        assert!(
            app.call("saveServerProperties", &json!(["proxy", edits]))
                .is_err()
        );
        assert_eq!(fs::read_to_string(&file)?, source);
    }
    let edit = json!({"key":"packet-limiter.interval","value":"3"});
    assert!(
        app.call(
            "saveServerProperties",
            &json!(["proxy", [props[0], edit, edit]])
        )
        .is_err()
    );
    success(app.call("saveServerProperties", &json!(["proxy", [props[0], edit]]))?)?;
    assert_eq!(
        fs::read_to_string(&file)?,
        source.replace("interval=1", "interval=3")
    );
    Ok(())
}

#[test]
fn legacy_velocity_link_edit_and_detach() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = App::new(dir.path())?;
    let proxy = fixture(&app, "proxy", "Velocity")?;
    let backend = fixture(&app, "backend", "Purpur")?;
    let paper = fixture(&app, "other", "Paper")?;
    fs::write(
        proxy.join("velocity.toml"),
        r#"bind="127.0.0.1:25577"
motd = "old" # keep me
online-mode = true
player-info-forwarding-mode = "modern"
forwarding-secret-file = "forwarding.secret"
[servers]
try = []
[forced-hosts]
[advanced]
compression-level = -1
"#,
    )?;
    fs::write(proxy.join("forwarding.secret"), "a".repeat(64))?;
    fs::create_dir(backend.join("config"))?;
    fs::write(
        backend.join("config/paper-global.yml"),
        "proxies:\n  velocity:\n    enabled: false\n    online-mode: true\n    secret: ''\n# do not drop\nworld-settings:\n  example: true\n",
    )?;
    fs::write(
        backend.join("server.properties"),
        "online-mode=true\nserver-port=25590\nserver-ip=\nmotd=test\n",
    )?;
    let action = |id: &str, mode: &str| {
        app.call(
            "changeVelocityNetwork",
            &json!(["proxy",{"backendId":id,"type":mode}]),
        )
    };
    success(action("backend", "attach")?)?;
    assert!(app.server("backend")?["proxyLink"]["primary"] == true);
    assert!(app.call("deleteServer", &json!(["proxy"])).is_err());
    for id in ["proxy", "backend"] {
        assert_eq!(app.server(id)?["velocityNetworkMember"], true);
        let refused = app.call("restoreBackup", &json!([id, "earlier.zip"]))?;
        assert_eq!(refused["success"], false);
        assert!(
            refused["error"]
                .as_str()
                .unwrap()
                .contains("Detach the Velocity network")
        );
    }
    assert!(
        app.call(
            "writeServerFile",
            &json!(["backend", "./server.properties", "server-ip=0.0.0.0"])
        )
        .is_err()
    );
    let saved = fs::read_to_string(backend.join("server.properties"))?;
    assert!(saved.contains("server-ip=127.0.0.1") && saved.contains("online-mode=false"));
    let mut props = app.call("getServerProperties", &json!(["proxy"]))?;
    let rows = props.as_array_mut().unwrap();
    assert!(
        rows.iter()
            .all(|v| v["key"] != "online-mode" && v["key"] != "forwarding-secret-file")
    );
    rows.iter_mut().find(|r| r["key"] == "motd").unwrap()["value"] = json!("new");
    success(app.call("saveServerProperties", &json!(["proxy", props]))?)?;
    assert!(
        app.call("saveServerProperties", &json!(["proxy", props]))
            .is_err()
    );
    assert!(fs::read_to_string(proxy.join("velocity.toml"))?.contains("\"new\" # keep me"));
    success(action("other", "attach")?)?;
    assert!(paper.join("config/paper-global.yml").is_file());
    success(action("other", "primary")?)?;
    let fresh = App::new(dir.path())?;
    assert_eq!(fresh.server("other")?["proxyLink"]["primary"], true);
    assert_eq!(fresh.server("backend")?["proxyLink"]["primary"], false);
    fs::write(backend.join("server.properties"), "online-mode=false\n")?;
    assert!(action("backend", "detach").is_err());
    fs::write(backend.join("server.properties"), saved)?;
    success(action("backend", "detach")?)?;
    success(action("other", "detach")?)?;
    let restored = fs::read_to_string(backend.join("server.properties"))?;
    assert!(
        restored.contains("server-port=25590")
            && restored.contains("online-mode=true")
            && restored.contains("motd=test")
    );
    assert!(fs::read_to_string(backend.join("config/paper-global.yml"))?.contains("# do not drop"));
    assert!(app.server("backend")?["proxyLink"].is_null());
    for id in ["proxy", "backend", "other"] {
        assert_eq!(app.server(id)?["velocityNetworkMember"], false);
    }
    Ok(())
}

#[test]
#[ignore = "Explicit EULA consent needed for local server startup"]
fn loopback_cardboard() -> Result<()> {
    ensure!(
        std::env::var("CATALYST_CARDBOARD_LIVE_TEST").as_deref() == Ok("1"),
        "Opt in only after accepting the Minecraft EULA"
    );
    let dir = tempfile::tempdir()?;
    let app = App::new(dir.path())?;
    let game = std::env::var("CATALYST_TEST_GAME").unwrap_or_else(|_| "26.4".into());
    ensure!(
        matches!(game.as_str(), "26.2" | "26.3" | "26.4"),
        "Unknown test game"
    );
    let config = json!({"name":"Private test","framework":"Cardboard","version":game,"ramMB":2048,"useNgrok":false,"enableAnalytics":true});
    let data = success(app.call("createServer", &json!([config]))?)?;
    let id = data["server"]["id"].as_str().unwrap();
    let root = app.server_path(id)?;
    if game == "26.2" {
        for (kind, project) in [("mod", "gvQqBUqZ"), ("plugin", "Vebnzrzj")] {
            let request = json!({"projectType":kind,"projectId":project});
            success(app.call("installModrinthProject", &json!([id, request]))?)?;
        }
    }
    let socket = std::net::TcpListener::bind("127.0.0.1:0")?;
    let port = socket.local_addr()?.port();
    fs::write(
        root.join("server.properties"),
        format!(
            "server-ip=127.0.0.1\nserver-port={port}\nonline-mode=true\nenable-rcon=false\nview-distance=3\nsimulation-distance=3\nlevel-type=minecraft:flat\n"
        ),
    )?;
    drop(socket);
    app.call("acceptEula", &json!([id]))?;
    let result = (|| -> Result<()> {
        for action in ["startServer", "restartServer"] {
            success(app.call(action, &json!([id]))?)?;
            let deadline = Instant::now() + Duration::from_secs(300);
            loop {
                std::thread::sleep(Duration::from_millis(450));
                let status = app.server(id)?["status"].clone();
                if status == "Online" {
                    break;
                }
                ensure!(
                    status != "Offline" && Instant::now() < deadline,
                    "Server failed to start"
                );
            }
            let deadline = Instant::now() + Duration::from_secs(25);
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let stats = app.call("getServerStats", &json!([id]))?;
                if stats["processMemoryMB"].as_u64().unwrap_or_default() > 0
                    && stats["tps"].as_f64().unwrap_or_default() > 0.0
                    && matches!(stats["tpsSource"].as_str(), Some("measured" | "estimated"))
                {
                    eprintln!("{action} {game} stats {stats}");
                    break;
                }
                ensure!(
                    Instant::now() < deadline,
                    "No memory or TPS reading for {game}: {stats}"
                );
            }
            ensure!(
                app.server(id)?["status"] == "Online",
                "Exited after startup"
            );
        }
        Ok(())
    })();
    app.shutdown();
    let result =
        result.and_then(|_| {
            let analytics = success(app.call("getAnalyticsData", &json!([id]))?)?;
            ensure!(
                analytics["data"]["overview"].is_object(),
                "Missing analytics"
            );
            let records = app.call("getServerLogs", &json!([id]))?;
            let log = records
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|line| line["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            ensure!(
                log.contains("CatalystAnalytics") && root.join("world/level.dat").is_file(),
                "Missing analytics or world"
            );
            if game == "26.2" {
                ensure!(
                    log.to_lowercase().contains("lithium")
                        && log.lines().any(|line| line.contains("LuckPerms")
                            && line.contains("Successfully enabled")),
                    "Hybrid content was not enabled"
                );
            }
            Ok(())
        });
    if result.is_err() {
        let logs = app.call("getServerLogs", &json!([id]))?;
        for entry in logs.as_array().unwrap().iter() {
            if let Some(line) = entry["text"].as_str()
                && !line.contains("JAVA_TOOL_OPTIONS")
                && !line.starts_with('\t')
            {
                eprintln!("{line}");
            }
        }
    }
    result?;
    ensure!(app.server(id)?["status"] == "Offline", "Shutdown failed");
    Ok(())
}

#[test]
#[ignore = "Downloads real mods and plugins to a temporary server without running them"]
fn hybrid_catalogs() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = cardboard_app(dir.path())?;
    let data = success(app.call(
        "createServer",
        &json!([{"name":"Hybrid catalogs","framework":"Cardboard","version":"26.2","ramMB":2048}]),
    )?)?;
    let id = data["server"]["id"].as_str().unwrap();
    let root = app.server_path(id)?;
    let choices = [
        ("mod", "fabric", "gvQqBUqZ", "lithium"),
        ("plugin", "cardboard", "Vebnzrzj", "luckperms"),
    ];
    let mut files = vec![];
    for (kind, loader, project, query) in choices {
        let hits = app.call(
            "searchModrinth",
            &json!([{"projectType":kind,"loader":loader,"gameVersion":"26.2","query":query}]),
        )?;
        ensure!(
            hits["hits"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["projectId"] == project),
            "Missing {query} in search"
        );
        let builds = app.call("listModrinthVersions", &json!([project, loader, "26.2"]))?;
        let mut request =
            json!({"projectType":kind,"projectId":project,"versionId":builds[0]["id"]});
        ensure!(request["versionId"].is_string(), "No build for {query}");
        let preview = success(app.call("previewModrinthInstall", &json!([id, request]))?)?;
        ensure!(
            preview["token"].is_string() && preview["files"].as_array().unwrap().len() == 1,
            "Unexpected plan {preview}"
        );
        let path = root
            .join(format!("{kind}s"))
            .join(preview["files"][0]["fileName"].as_str().unwrap());
        ensure!(!path.exists(), "Preview wrote a file");
        request["token"] = preview["token"].clone();
        success(app.call("installModrinthProject", &json!([id, request]))?)?;
        ensure!(path.is_file(), "Missing installed file");
        eprintln!("Verified {}", path.file_name().unwrap().to_string_lossy());
        files.push(path);
    }
    let backup = success(app.call("createBackup", &json!([id, "Catalog test"]))?)?;
    for (kind, _, project, _) in choices {
        success(app.call("removeModrinthInstall", &json!([id, project, kind]))?)?;
    }
    assert!(files.iter().all(|p| !p.exists()));
    success(app.call("restoreBackup", &json!([id, backup["backup"]["filename"]]))?)?;
    assert!(files.iter().all(|p| p.is_file()));
    for (kind, _, project, _) in choices {
        assert_eq!(
            app.call("listModrinthInstalls", &json!([id, kind]))?[0]["projectId"],
            project
        );
    }
    Ok(())
}

#[test]
#[ignore = "Live Fabric launcher, version metadata and loader"]
fn fabric_switch_and_rollback() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = App::new(dir.path())?;
    let game = "26.4";
    let resolved = app.call("listFabricLoaders", &json!([game]))?;
    let pinned = resolved["versions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["stable"] == false && !v["version"].as_str().unwrap_or("").contains("-"))
        .context("Missing an alternate loader")?["version"]
        .clone();
    let data=success(app.call("createServer",&json!([{"name":"Fabric test","framework":"Fabric","version":game,"fabricLoaderSelection":pinned,"ramMB":2048}]))?)?;
    let id = data["server"]["id"].as_str().unwrap();
    let root = app.server_path(id)?;
    let script = fs::read(root.join("start.bat"))?;
    assert_eq!(app.server(id)?["fabricLoaderVersion"], pinned);
    assert_eq!(
        success(app.call("applyFabricLoader", &json!([id, "stable"]))?)?["updated"],
        true
    );
    let updated = app.server(id)?;
    ensure!(
        updated["fabricLoaderVersion"] != pinned,
        "Upgrade did not take effect"
    );
    eprintln!("Verified {} to {}", pinned, updated["fabricLoaderVersion"]);
    success(app.call("applyFabricLoader", &json!([id, "rollback"]))?)?;
    assert_eq!(app.server(id)?["fabricLoaderVersion"], pinned);
    assert_eq!(fs::read(root.join("start.bat"))?, script);
    fs::write(root.join("start.bat"), "my custom launch script")?;
    assert!(
        app.call("applyFabricLoader", &json!([id, "latest"]))
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(root.join("start.bat"))?,
        "my custom launch script"
    );
    Ok(())
}
