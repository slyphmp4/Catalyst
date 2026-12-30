mod admin;
mod analytics;
mod assets;
mod block_icon;
mod catalog;
mod closing;
mod commands;
mod console;
mod dashboard;
pub mod design;
mod files;
mod fleet;
mod history;
mod lifecycle;
mod motion;
mod navigation;
mod overview;
mod page_context;
mod platforms;
mod preferences;
mod segmented;
mod service;
mod shell;
mod smooth;
mod toggle;
mod tray;
mod window;

use admin::{Admin, Properties};
use analytics::Analytics;
use catalog::Catalog;
use catalyst::App as Services;
use design::{column, row, text};
use files::Files;
use fleet::{Fleet, FleetEvent};
use gpui_kit::{
    component::{
        WindowExt,
        button::{Button, ButtonVariants},
    },
    *,
};
use overview::Overview;
use preferences::{Assistant, AssistantEvent, PrefEvent, Preferences};
use serde_json::{Value, json};
pub use service::{Registry, run};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

pub use window::launch;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Page {
    Dashboard,
    Servers,
    Analytics,
    Settings,
    Server,
}
#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Tab {
    #[default]
    Overview,
    Content,
    Plugins,
    Network,
    Files,
    Properties,
    Analytics,
    Settings,
}

impl Tab {
    const ALL: [Self; 8] = [
        Self::Overview,
        Self::Content,
        Self::Plugins,
        Self::Network,
        Self::Files,
        Self::Properties,
        Self::Analytics,
        Self::Settings,
    ];

    fn label(self, framework: &str) -> &'static str {
        match self {
            Self::Overview => "Overview",
            Self::Content => match framework {
                "Paper" | "Purpur" | "Velocity" => "Plugins",
                "Fabric" | "Cardboard" | "Forge" => "Mods",
                _ => "Content",
            },
            Self::Plugins => "Plugins",
            Self::Network => "Network",
            Self::Files => "Files",
            Self::Properties => "Properties",
            Self::Analytics => "Analytics",
            Self::Settings => "Settings",
        }
    }
}

struct Server {
    id: String,
    tab: Tab,
    overview: Entity<Overview>,
    files: Entity<Files>,
    properties: Entity<Properties>,
    admin: Entity<Admin>,
    catalog: Option<Entity<Catalog>>,
    plugins: Option<Entity<Catalog>>,
    network_busy: bool,
    tunnel_prompt: Option<String>,
    network_result: Option<Result<String, String>>,
    analytics: Option<Entity<Analytics>>,
}
impl Server {
    fn new(
        service: &Arc<Services>,
        record: &Value,
        w: &mut Window,
        cx: &mut Context<Desktop>,
    ) -> Self {
        let desktop = cx.weak_entity();
        let overview = cx.new(|cx| Overview::new(service.clone(), record, w, cx));
        let files = cx.new(|cx| Files::new(service.clone(), record, w, cx));
        let properties = cx.new(|cx| Properties::new(service.clone(), record, w, cx));
        let admin = cx.new(|cx| Admin::new(service.clone(), record, w, cx));
        let f = files.downgrade();
        let p = properties.downgrade();
        admin.update(cx, |admin, _| {
            admin.on_restore(move |_, cx| {
                let _ = f.update(cx, |files, cx| files.invalidate(cx));
                let _ = p.update(cx, |props, cx| props.invalidate(cx));
                // The backup brought its own plugins and mods, so Content has to load again.
                let _ = desktop.update(cx, |desktop, _| {
                    if let Some(server) = &mut desktop.server {
                        server.catalog = None;
                        server.plugins = None;
                    }
                });
            })
        });
        Self {
            id: text(record, "id").into(),
            tab: Tab::Overview,
            overview,
            files,
            properties,
            admin,
            catalog: None,
            plugins: None,
            network_busy: false,
            tunnel_prompt: None,
            network_result: None,
            analytics: None,
        }
    }
    fn dirty(&self, cx: &App) -> bool {
        self.files.read(cx).dirty(cx)
            || self.properties.read(cx).dirty(cx)
            || self.admin.read(cx).dirty(cx)
    }
    fn mutating(&self, cx: &App) -> bool {
        self.network_busy
            || [&self.catalog, &self.plugins]
                .into_iter()
                .flatten()
                .any(|c| c.read(cx).mutating())
            || self.files.read(cx).mutating()
            || self.properties.read(cx).mutating()
            || self.admin.read(cx).mutating()
            || service::installing(cx)
    }
    fn guards(&self, cx: &mut App) {
        let dirty = self.files.read(cx).dirty(cx) || self.properties.read(cx).dirty(cx);
        let mutating = self.network_busy
            || service::installing(cx)
            || self.files.read(cx).mutating()
            || self.properties.read(cx).mutating()
            || [&self.catalog, &self.plugins]
                .into_iter()
                .flatten()
                .any(|c| c.read(cx).mutating());
        self.admin.update(cx, |admin, cx| {
            if admin.set_file_guards(dirty, mutating) {
                cx.notify();
            }
        });
    }
}

struct Desktop {
    service: Arc<Services>,
    registry: Entity<Registry>,
    page: Page,
    history: history::History,
    server: Option<Server>,
    fleet: Entity<Fleet>,
    preferences: Entity<Preferences>,
    assistant: Entity<Assistant>,
    show_assistant: bool,
    standalone: Option<(String, Entity<Analytics>)>,
    theme: String,
    top: bool,
    hide_addresses: bool,
    ask_close: bool,
    closing: bool,
    /// The servers that ran when closing began; the closing screen lists them.
    closing_servers: Vec<String>,
    close_check: bool,
    close_prompt: bool,
    session_hold: Option<&'static str>,
    closing_error: Option<String>,
    persisted: (String, bool, bool),
    persist_in_flight: bool,
    registry_rev: u64,
    properties_rev: u64,
    status_rev: u64,
    /// None while a check is running, which includes the backups it makes.
    next_backup: Option<Instant>,
    _watches: Vec<Subscription>,
    _heartbeat: Task<()>,
}

impl Desktop {
    fn new(
        service: Arc<Services>,
        settings: &Value,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mode = match text(settings, "theme") {
            mode @ ("dark" | "light" | "system") => mode,
            _ => "system",
        };
        let top = settings["alwaysOnTop"].as_bool().unwrap_or(false);
        let hide_addresses = settings["hideAddresses"].as_bool().unwrap_or(false);
        cx.set_global(design::Privacy(hide_addresses));
        design::set_theme(mode, Some(w), cx);
        window::topmost(w, top);
        let registry = Registry::init(&service, cx);
        let fleet = cx.new(|cx| Fleet::new(service.clone(), registry.clone(), w, cx));
        let preferences =
            cx.new(|cx| Preferences::new(service.clone(), mode.into(), top, hide_addresses, w, cx));
        let assistant = cx.new(|cx| Assistant::new(service.clone(), w, cx));
        preferences.update(cx, |view, cx| view.connect_assistant(&assistant, cx));
        let watches = vec![
            Self::command_shortcut(cx),
            cx.subscribe_in(&fleet, w, |this, _, event, w, cx| match event {
                FleetEvent::Server(id, action) => this.server_action(id, *action, w, cx),
                FleetEvent::Refresh => this.reload(cx),
            }),
            cx.subscribe_in(&preferences, w, |this, _, event, w, cx| match event {
                PrefEvent::Theme(mode) => {
                    this.theme.clone_from(mode);
                    design::set_theme(mode, Some(w), cx);
                    this.persist(w, cx);
                }
                PrefEvent::AlwaysOnTop(top) => {
                    this.top = *top;
                    window::topmost(w, *top);
                    this.persist(w, cx);
                }
                PrefEvent::AskBeforeClose(ask) => this.ask_close = *ask,
                PrefEvent::HideAddresses(hide) => {
                    this.hide_addresses = *hide;
                    cx.set_global(design::Privacy(*hide));
                    this.persist(w, cx);
                    cx.refresh_windows();
                }
            }),
            cx.subscribe_in(&assistant, w, |this, _, event, w, cx| {
                match event {
                    AssistantEvent::Settings => {
                        this.show_assistant = false;
                        this.preferences
                            .update(cx, |p, cx| p.show_assistant_settings(cx));
                        this.navigate(Page::Settings, w, cx);
                    }
                    AssistantEvent::Close => this.show_assistant = false,
                }
                cx.notify();
            }),
            cx.observe_in(&registry, w, |this, _, w, cx| this.synchronize(w, cx)),
            cx.observe(&preferences, |_, _, cx| cx.notify()),
            cx.observe(&assistant, |_, _, cx| cx.notify()),
            cx.observe_window_appearance(w, |this, w, cx| {
                if this.theme == "system" {
                    design::set_theme("system", Some(w), cx);
                }
            }),
        ];
        let weak = cx.weak_entity();
        w.on_window_should_close(cx, move |w, cx| {
            let _ = weak.update(cx, |this, cx| this.close(w, cx));
            false
        });
        window::guard_session(w);
        let timer = cx.background_executor().clone();
        let heartbeat = cx.spawn_in(w, async move |view, cx| {
            loop {
                timer.timer(service::TICK).await;
                if view.update_in(cx, |this, w, cx| this.tick(w, cx)).is_err() {
                    break;
                }
            }
        });
        Self {
            service,
            registry,
            page: Page::Dashboard,
            history: Default::default(),
            server: None,
            fleet,
            preferences,
            assistant,
            show_assistant: false,
            standalone: None,
            theme: mode.into(),
            top,
            hide_addresses,
            ask_close: true,
            closing: false,
            closing_servers: Vec::new(),
            close_check: false,
            close_prompt: false,
            session_hold: None,
            closing_error: None,
            persisted: (mode.into(), top, hide_addresses),
            persist_in_flight: false,
            registry_rev: 0,
            properties_rev: 0,
            status_rev: 0,
            next_backup: Some(Instant::now() + Duration::from_secs(60)),
            _watches: watches,
            _heartbeat: heartbeat,
        }
    }
}
