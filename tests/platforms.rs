use anyhow::{Result, ensure};
use catalyst::App;
use serde_json::{Value, json};
use std::{
    fs,
    time::{Duration, Instant},
};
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
    let props = app.call("getServerProperties", &json!([id]))?;
    ensure!(
        props
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["key"] == "bind" && v["value"].as_str().unwrap().starts_with("127.0.0.1:")),
        "Invalid bind"
    );
    success(app.call("startServer", &json!([id]))?)?;
    let deadline = Instant::now() + Duration::from_secs(60);
    let mut online = false;
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(300));
        let status = app.server(id)?["status"].clone();
        if status == "Online" {
            online = true;
            break;
        }
        if status == "Offline" {
            break;
        }
    }
    app.shutdown();
    ensure!(
        online,
        "Velocity failed: {}",
        app.call("getServerLogs", &json!([id]))?
    );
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
    let app = App::new(dir.path())?;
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
    Ok(())
}
