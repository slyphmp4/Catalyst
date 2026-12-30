mod view;

use crate::desktop::tray::TrayExt;

use std::{
    cell::Cell,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use catalyst::App;
use gpui_kit::component::{
    Disableable, Icon, IconName, WindowExt,
    button::{Button, ButtonVariants},
    checkbox::Checkbox,
    dialog::DialogId,
    input::{Input, InputEvent, InputState},
    progress::Progress,
};
use gpui_kit::{prelude::*, *};
use serde_json::{Value, json};

use super::super::{
    design::{Metrics, Palette, TypeRole, capsule, column, row, scroll, text, typography},
    run,
};

const SOFTWARE: [(&str, &str); 6] = [
    ("Paper", "Optimized server with plugins"),
    ("Purpur", "Paper with extra gameplay settings"),
    ("Fabric", "Lightweight mod loader"),
    ("Cardboard", "Fabric mods and Bukkit plugins"),
    ("Velocity", "Proxy for connecting multiple servers"),
    ("Vanilla", "Original Minecraft server"),
];

pub(super) enum Operation {
    Create(Option<String>),
    Import(String),
    Rename(String, String),
    Delete(String, String),
}

impl Operation {
    fn title(&self) -> &'static str {
        match self {
            Self::Create(_) => "Create server",
            Self::Import(_) => "Import server",
            Self::Rename(..) => "Rename server",
            Self::Delete(..) => "Delete server?",
        }
    }

    fn action_label(&self) -> &'static str {
        match self {
            Self::Delete(..) => "Delete server",
            Self::Rename(..) => "Save name",
            _ => self.title(),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Step {
    Software,
    Version,
    Setup,
}

impl Step {
    const ALL: [Self; 3] = [Self::Software, Self::Version, Self::Setup];

    fn previous(self) -> Option<Self> {
        match self {
            Self::Software => None,
            Self::Version => Some(Self::Software),
            Self::Setup => Some(Self::Version),
        }
    }

    fn title(self) -> &'static str {
        match self {
            Self::Software => "Choose server software",
            Self::Version => "Choose a version",
            Self::Setup => "Set up your server",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Field {
    Name,
    Version,
    Memory,
    Eula,
}

enum Load<T> {
    Loading,
    Ready(T),
    Failed(String),
}

/// Keep the current selection when it is still visible. On a new filter,
/// prefer an exact version, then the first visible release.
fn filtered_version<'a>(versions: &'a [String], value: &str, query: &str) -> Option<&'a str> {
    let query = query.trim();
    let versions = versions.iter().map(String::as_str);
    versions
        .clone()
        .find(|&v| v == query)
        .or_else(|| versions.clone().find(|&v| v == value && v.contains(query)))
        .or_else(|| versions.clone().find(|v| v.contains(query)))
}

fn eula_ready(software: &str, accepted: bool) -> bool {
    software == "Velocity" || accepted
}

type Done = Box<dyn FnOnce(&mut gpui_kit::App)>;

pub(super) struct Editor {
    app: Arc<App>,
    operation: Operation,
    name: Option<Entity<InputState>>,
    create: Option<Create>,
    busy: bool,
    invalid: Option<Field>,
    problem: Option<String>,
    done: Option<Done>,
    dialog: Option<DialogId>,
}

struct Create {
    step: Step,
    label_changed_at: Option<Instant>,
    software: &'static str,
    software_focus: FocusHandle,
    version: Entity<InputState>,
    query: Entity<InputState>,
    versions_scroll: ScrollHandle,
    ram: Entity<InputState>,
    catalog: Load<Vec<String>>,
    catalog_request: u64,
    snapshots: bool,
    loader: String,
    loaders: Vec<String>,
    proxy: Option<String>,
    proxies: Vec<Value>,
    limit: Load<u64>,
    analytics: bool,
    eula: bool,
    progress: Option<Value>,
    progress_task: Option<Task<()>>,
}

impl Create {
    fn select(&mut self, version: &str, w: &mut Window, cx: &mut Context<Editor>) {
        if self.version.read(cx).value().trim() == version {
            return;
        }
        self.loader = "stable".into();
        self.loaders.clear();
        self.proxies.clear();
        self.version
            .update(cx, |state, cx| state.set_value(version, w, cx));
    }

    fn filter(&mut self, w: &mut Window, cx: &mut Context<Editor>) {
        if let Load::Ready(versions) = &self.catalog {
            let query = self.query.read(cx).value();
            let current = self.version.read(cx).value();
            let selected = filtered_version(versions, current.trim(), &query)
                .unwrap_or_default()
                .to_owned();
            let index = versions
                .iter()
                .filter(|v| v.contains(query.trim()))
                .position(|v| *v == selected)
                .unwrap_or_default();
            self.versions_scroll.scroll_to_item(index);
            self.select(&selected, w, cx);
        }
    }
}

impl Editor {
    pub(super) fn open(
        app: Arc<App>,
        operation: Operation,
        window: &mut Window,
        cx: &mut gpui_kit::App,
        done: impl FnOnce(&mut gpui_kit::App) + 'static,
    ) {
        let title = operation.title();
        let creating = matches!(operation, Operation::Create(_));
        let view = cx.new(|cx| {
            let initial = match &operation {
                Operation::Create(_) => Some(""),
                Operation::Import(path) => Some(
                    Path::new(path)
                        .file_stem()
                        .and_then(|name| name.to_str())
                        .unwrap_or("Imported server"),
                ),
                Operation::Rename(_, name) => Some(name.as_str()),
                Operation::Delete(..) => None,
            };
            let name = initial.map(|value| {
                cx.new(|cx| {
                    InputState::new(window, cx)
                        .placeholder("My Minecraft Server")
                        .default_value(value.to_owned())
                })
            });
            if let Some(name) = &name {
                Self::watch(name, Field::Name, window, cx);
            }
            let create = creating.then(|| {
                let version = cx.new(|cx| InputState::new(window, cx).placeholder("1.21.11"));
                let query =
                    cx.new(|cx| InputState::new(window, cx).placeholder("Filter versions…"));
                let ram = cx.new(|cx| InputState::new(window, cx).default_value("4096"));
                Self::watch(&version, Field::Version, window, cx);
                Self::watch(&ram, Field::Memory, window, cx);
                cx.subscribe_in(&query, window, |this, _, event, w, cx| match event {
                    InputEvent::Change => {
                        if let Some(create) = &mut this.create {
                            create.filter(w, cx);
                        }
                        this.invalid = None;
                        cx.notify();
                    }
                    InputEvent::PressEnter { .. } if this.version(cx).is_ok() => {
                        this.primary(w, cx)
                    }
                    _ => {}
                })
                .detach();
                Create {
                    step: Step::Software,
                    label_changed_at: None,
                    software: "Paper",
                    software_focus: cx.focus_handle(),
                    version,
                    query,
                    versions_scroll: ScrollHandle::new(),
                    ram,
                    catalog: Load::Loading,
                    catalog_request: 0,
                    snapshots: false,
                    loader: "stable".into(),
                    loaders: vec![],
                    proxy: match &operation {
                        Operation::Create(proxy) => proxy.clone(),
                        _ => None,
                    },
                    proxies: vec![],
                    limit: Load::Loading,
                    analytics: true,
                    eula: false,
                    progress: None,
                    progress_task: None,
                }
            });
            Self {
                app,
                operation,
                name,
                create,
                busy: false,
                invalid: None,
                problem: None,
                done: Some(Box::new(done)),
                dialog: None,
            }
        });
        if creating {
            view.update(cx, |this, cx| {
                this.load_versions(window, cx);
                this.load_memory(window, cx);
            });
        }
        let initial_focus = Cell::new(true);
        let editor = view.clone();
        let dialog = window.open_tray(cx, move |dialog, window, cx| {
            if initial_focus.replace(false) {
                let editor = view.read(cx);
                let focus = editor
                    .create
                    .as_ref()
                    .map(|create| create.software_focus.clone())
                    .or_else(|| editor.name.as_ref().map(|input| input.focus_handle(cx)));
                if let Some(focus) = focus {
                    focus.focus(window, cx);
                }
            }
            dialog
                .when(!creating, |dialog| dialog.title(title))
                .width(px(if creating { 540. } else { 448. }))
                .overlay_closable(false)
                .close_button(false)
                .keyboard(false)
                .child(view.clone())
        });
        editor.update(cx, |this, _| this.dialog = Some(dialog));
    }

    fn watch(
        input: &Entity<InputState>,
        field: Field,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe_in(
            input,
            window,
            move |this, _, event, window, cx| match event {
                InputEvent::Change => {
                    if !this.busy {
                        this.problem = None;
                    }
                    cx.notify();
                }
                InputEvent::PressEnter { .. } if field == Field::Name && this.create.is_some() => {
                    this.focus_field(Field::Memory, window, cx);
                }
                InputEvent::PressEnter { .. } => this.primary(window, cx),
                _ => {}
            },
        )
        .detach();
    }

    fn focus_field(&self, field: Field, window: &mut Window, cx: &mut Context<Self>) {
        let input = match field {
            Field::Name => self.name.as_ref(),
            Field::Version => self.create.as_ref().map(|create| match &create.catalog {
                Load::Ready(_) => &create.query,
                _ => &create.version,
            }),
            Field::Eula => None,
            Field::Memory => self
                .create
                .as_ref()
                .and_then(|create| matches!(create.limit, Load::Ready(_)).then_some(&create.ram)),
        };
        if let Some(input) = input {
            input.focus_handle(cx).focus(window, cx);
        }
    }

    fn move_to(&mut self, step: Step, window: &mut Window, cx: &mut Context<Self>) {
        let create = self
            .create
            .as_mut()
            .expect("create editor has create fields");
        if (create.step == Step::Setup) != (step == Step::Setup) {
            create.label_changed_at = Some(Instant::now());
        }
        create.step = step;
        self.invalid = None;
        self.problem = None;
        match step {
            Step::Software => create.software_focus.focus(window, cx),
            Step::Version => self.focus_field(Field::Version, window, cx),
            Step::Setup => {
                let game = create.version.read(cx).value().trim().to_owned();
                let request = create.catalog_request;
                let fabric = create.software == "Fabric";
                let compatible = catalyst::can_link_backend(create.software, &game);
                if !compatible {
                    create.proxy = None;
                    create.proxies.clear();
                }
                if fabric || compatible {
                    let action = if fabric {
                        "listFabricLoaders"
                    } else {
                        "getServers"
                    };
                    run(
                        self.app.clone(),
                        action,
                        json!([game]),
                        window,
                        cx,
                        move |this, result, _, cx| {
                            if let Some(c) = &mut this.create
                                && request == c.catalog_request
                                && c.version.read(cx).value().trim() == game
                            {
                                if fabric {
                                    match crate::desktop::platforms::versions(result) {
                                        Ok(v) => c.loaders = v,
                                        Err(e) => this.problem = Some(e),
                                    }
                                } else if let Ok(Value::Array(rows)) = result {
                                    c.proxies = rows
                                        .into_iter()
                                        .filter(|s| {
                                            s["framework"] == "Velocity"
                                                && matches!(text(s, "status"), "Idle" | "Offline")
                                        })
                                        .collect();
                                    if let Some(proxy) = &c.proxy
                                        && !c.proxies.iter().any(|r| r["id"] == *proxy)
                                    {
                                        c.proxy = None;
                                        this.problem = Some("The proxy is unavailable. Stop it to link this server.".into());
                                    }
                                } else {
                                    c.proxies.clear();
                                    c.proxy = None;
                                    this.problem = Some(
                                        "Could not load available proxies. Try again in Network."
                                            .into(),
                                    );
                                }
                            }
                        },
                    )
                }
                self.focus_field(Field::Name, window, cx);
            }
        }
        cx.notify();
    }

    fn leading(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        match self
            .create
            .as_ref()
            .and_then(|create| create.step.previous())
        {
            Some(step) => self.move_to(step, window, cx),
            None => self.close(window, cx),
        }
    }

    /// Closes this editor and nothing else: the prompt to quit Catalyst can be open above it.
    fn close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(dialog) = self.dialog.take() {
            window.close_dialog_by_id(dialog, cx);
        }
    }

    fn primary(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        match self.create.as_ref().map(|create| create.step) {
            Some(Step::Software) => self.move_to(Step::Version, window, cx),
            Some(Step::Version) => {
                if self.version(cx).is_ok() {
                    self.move_to(Step::Setup, window, cx);
                } else {
                    self.show_invalid(Field::Version, window, cx);
                }
            }
            Some(Step::Setup) | None => self.submit(window, cx),
        }
    }

    fn show_invalid(&mut self, field: Field, window: &mut Window, cx: &mut Context<Self>) {
        self.invalid = Some(field);
        self.problem = None;
        self.focus_field(field, window, cx);
        cx.notify();
    }

    fn software(&mut self, software: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(create) = &mut self.create else {
            return;
        };
        if self.busy || create.software == software {
            return;
        }
        if software == "Velocity" || create.software == "Velocity" {
            create.ram.update(cx, |v, cx| {
                v.set_value(
                    if software == "Velocity" {
                        "1024"
                    } else {
                        "4096"
                    },
                    window,
                    cx,
                )
            });
        }
        create.software = software;
        create.loader = "stable".into();
        create.loaders.clear();
        if !matches!(software, "Paper" | "Purpur") {
            create.proxy = None;
        }
        create.proxies.clear();
        create.snapshots = false;
        create.eula = false;
        create
            .query
            .update(cx, |state, cx| state.set_value("", window, cx));
        create
            .version
            .update(cx, |state, cx| state.set_value("", window, cx));
        self.problem = None;
        self.load_versions(window, cx);
    }

    fn load_versions(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(create) = &mut self.create else {
            return;
        };
        create.catalog_request = create.catalog_request.wrapping_add(1);
        let request = create.catalog_request;
        create.catalog = Load::Loading;
        cx.notify();
        run(
            self.app.clone(),
            "listMinecraftVersions",
            json!([create.software, create.snapshots]),
            window,
            cx,
            move |this, result, window, cx| {
                let Some(create) = &mut this.create else {
                    return;
                };
                if request != create.catalog_request {
                    return;
                }
                create.catalog = match result.and_then(|data| {
                    serde_json::from_value::<Vec<String>>(data)
                        .map_err(|_| "Couldn't read the version list.".to_owned())
                }) {
                    Ok(versions) if versions.is_empty() => {
                        Load::Failed("No versions were returned.".to_owned())
                    }
                    Ok(versions) => Load::Ready(versions),
                    Err(problem) => Load::Failed(problem),
                };
                create.filter(window, cx);
                if create.step == Step::Version {
                    this.focus_field(Field::Version, window, cx);
                }
                cx.notify();
            },
        );
    }

    fn load_memory(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(create) = &mut self.create else {
            return;
        };
        create.limit = Load::Loading;
        cx.notify();
        run(
            self.app.clone(),
            "getSystemInfo",
            json!([]),
            window,
            cx,
            |this, result, window, cx| {
                let Some(create) = &mut this.create else {
                    return;
                };
                create.limit = match result.and_then(|data| {
                    data["maxRamMB"]
                        .as_u64()
                        .filter(|max| *max >= 512)
                        .ok_or_else(|| "Couldn't read the system memory limit.".to_owned())
                }) {
                    Ok(max) => {
                        if create.ram.read(cx).value().trim() == "4096" && max < 4096 {
                            create.ram.update(cx, |state, cx| {
                                state.set_value(max.to_string(), window, cx)
                            });
                        }
                        Load::Ready(max)
                    }
                    Err(problem) => Load::Failed(problem),
                };
                cx.notify();
            },
        );
    }

    fn name(&self, cx: &gpui_kit::App) -> Result<SharedString, &'static str> {
        let name = self
            .name
            .as_ref()
            .expect("named server editor")
            .read(cx)
            .value();
        if name.trim().is_empty() {
            Err("Enter a server name.")
        } else {
            Ok(name)
        }
    }

    fn version(&self, cx: &gpui_kit::App) -> Result<SharedString, &'static str> {
        let create = self
            .create
            .as_ref()
            .expect("create editor has create fields");
        let version = create.version.read(cx).value();
        if matches!(create.catalog, Load::Loading) {
            return Err("Wait for the version list to load.");
        }
        if let Load::Ready(versions) = &create.catalog
            && (!version.contains(create.query.read(cx).value().trim())
                || !versions.iter().any(|entry| entry == version.trim()))
        {
            return Err("Select a version from the list.");
        }
        if create.software == "Velocity"
            && !create.snapshots
            && version.trim().ends_with("-SNAPSHOT")
        {
            return Err("Enable snapshots to choose a preview build.");
        }
        if version.trim().is_empty() {
            Err("Enter a version or choose one from the list.")
        } else {
            Ok(version)
        }
    }

    fn heap(&self, cx: &gpui_kit::App) -> Result<u64, String> {
        let create = self
            .create
            .as_ref()
            .expect("create editor has create fields");
        let Load::Ready(max) = create.limit else {
            return Err("Check available memory before creating a server.".to_owned());
        };
        create
            .ram
            .read(cx)
            .value()
            .trim()
            .parse::<u64>()
            .ok()
            .filter(|ram| (512..=max).contains(ram))
            .ok_or_else(|| format!("Enter a whole number from 512 to {max} MB for the Java heap."))
    }

    fn request(&self, cx: &gpui_kit::App) -> Result<(&'static str, Value, String), Field> {
        if let Operation::Delete(id, name) = &self.operation {
            return Ok(("deleteServer", json!([id]), format!("Deleted {name}.")));
        }
        let name = self.name(cx).map_err(|_| Field::Name)?;
        let name = name.trim();
        Ok(match &self.operation {
            Operation::Create(_) => {
                let create = self
                    .create
                    .as_ref()
                    .expect("create editor has create fields");
                let version = self.version(cx).map_err(|_| Field::Version)?;
                let ram = self.heap(cx).map_err(|_| Field::Memory)?;
                if !eula_ready(create.software, create.eula) {
                    return Err(Field::Eula);
                }
                (
                    "createServer",
                    json!([{
                        "name": name, "framework": create.software, "version": version.trim(),
                        "ramMB": ram,
                        "fabricLoaderSelection": create.loader,
                        "proxyId": create.proxy,
                        "enableAnalytics": create.analytics && matches!(create.software, "Paper" | "Purpur" | "Cardboard")
                    }]),
                    format!("Created {name}."),
                )
            }
            Operation::Import(path) => (
                "importServer",
                json!([path, name]),
                format!("Imported {name}."),
            ),
            Operation::Rename(id, _) => (
                "updateServerSettings",
                json!([id, {"name": name}]),
                format!("Renamed server to {name}."),
            ),
            Operation::Delete(..) => unreachable!("handled above"),
        })
    }

    fn finish(
        &mut self,
        message: String,
        warning: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use gpui_kit::component::notification::Notification;
        self.close(window, cx);
        window.push_notification(
            if warning {
                Notification::warning(message).autohide(false)
            } else {
                Notification::success(message)
            }
            .placement(Anchor::BottomRight),
            cx,
        );
        if let Some(done) = self.done.take() {
            done(cx);
        }
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let (action, args, message) = match self.request(cx) {
            Ok(request) => request,
            Err(field) => {
                self.show_invalid(field, window, cx);
                return;
            }
        };
        self.invalid = None;
        self.problem = None;
        self.busy = true;
        if let Some(create) = &mut self.create {
            let app = self.app.clone();
            let mut revision = app.event_revision("serverCreationProgress");
            let executor = cx.background_executor().clone();
            create.progress = None;
            create.progress_task = Some(cx.spawn(async move |view, cx| {
                loop {
                    executor.timer(Duration::from_millis(120)).await;
                    if let Some((next_revision, progress)) =
                        app.event("serverCreationProgress", revision)
                    {
                        revision = next_revision;
                        if view
                            .update(cx, |this, cx| {
                                if let Some(create) = &mut this.create {
                                    create.progress = Some(progress);
                                    cx.notify();
                                }
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }));
        }
        cx.notify();
        run(
            self.app.clone(),
            action,
            args,
            window,
            cx,
            move |this, result, window, cx| {
                this.busy = false;
                if let Some(create) = &mut this.create {
                    create.progress_task = None;
                }
                match result {
                    Ok(data) => {
                        let warning = data["server"]["linkWarning"].is_string();
                        let message = if action == "createServer" {
                            if let Some(warning) = data["server"]["linkWarning"].as_str() {
                                format!("Created server. {warning}")
                            } else {
                                data["server"]["name"]
                                    .as_str()
                                    .map_or(message, |actual| format!("Created {actual}."))
                            }
                        } else {
                            message
                        };
                        let accept = this
                            .create
                            .as_ref()
                            .is_some_and(|create| create.eula && create.software != "Velocity")
                            .then(|| data["server"]["id"].as_str().map(str::to_owned))
                            .flatten();
                        if let Some(id) = accept {
                            // Accept the EULA before reporting back, so the first start
                            // doesn't ask again from a stale registry record.
                            this.busy = true;
                            run(
                                this.app.clone(),
                                "acceptEula",
                                json!([id]),
                                window,
                                cx,
                                move |this, result, window, cx| {
                                    this.busy = false;
                                    let warning = warning || result.is_err();
                                    let message = match result {
                                        Err(reason) => format!(
                                            "{message} Could not save the EULA choice. {reason}"
                                        ),
                                        Ok(_) => message,
                                    };
                                    this.finish(message, warning, window, cx);
                                },
                            );
                            return;
                        }
                        this.finish(message, warning, window, cx);
                    }
                    Err(problem) => {
                        this.problem = Some(problem);
                        cx.notify();
                    }
                }
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::{SOFTWARE, eula_ready, filtered_version};

    #[test]
    fn version_filter_preserves_visible_choices_and_clears_stale_ones() {
        let releases = ["1.21.11", "1.21.10", "1.21.1", "1.20.5"].map(str::to_owned);
        let pick = |current: &str, filter: &str| filtered_version(&releases, current, filter);
        assert_eq!(pick("", ""), Some("1.21.11"));
        assert_eq!(pick("1.21.10", "1.21"), Some("1.21.10"));
        assert_eq!(pick("1.21.11", " 1.21.1 "), Some("1.21.1"));
        assert_eq!(pick("1.21.11", "1.20"), Some("1.20.5"));
        assert_eq!(pick("1.21.11", "1.19"), None);
    }

    #[test]
    fn only_a_proxy_can_skip_the_game_server_eula() {
        for (software, _) in SOFTWARE {
            assert_eq!(eula_ready(software, false), software == "Velocity");
            assert!(eula_ready(software, true));
        }
    }
}
