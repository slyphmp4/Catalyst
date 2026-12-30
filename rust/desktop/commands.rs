use super::{
    design::{Palette, TypeRole, scroll, typography},
    *,
};
use gpui_kit::component::{
    Icon, IconName,
    input::{Input, InputEvent, InputState},
};

#[derive(Clone)]
enum Action {
    Page(Page),
    Create,
    Import,
    Assistant,
    Server(String, ServerAction),
}

impl Action {
    fn icon(&self) -> &'static str {
        match self {
            Self::Page(Page::Dashboard) => "icons/house.svg",
            Self::Page(Page::Servers | Page::Server) => "icons/server.svg",
            Self::Page(Page::Analytics) => "icons/chart-no-axes-column.svg",
            Self::Page(Page::Settings) => "icons/settings.svg",
            Self::Create => "icons/plus.svg",
            Self::Import => "icons/upload.svg",
            Self::Assistant => "icons/message-circle.svg",
            Self::Server(_, ServerAction::Open) => "icons/terminal.svg",
            Self::Server(_, ServerAction::Start) => "icons/play.svg",
            Self::Server(_, ServerAction::Stop) => "icons/square.svg",
            Self::Server(_, ServerAction::Restart) => "icons/rotate-cw.svg",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ServerAction {
    Open,
    Start,
    Stop,
    Restart,
}

impl ServerAction {
    fn available(self, status: &str) -> bool {
        match self {
            Self::Open => true,
            Self::Start => design::can_start(status),
            Self::Stop => matches!(status, "Online" | "Starting"),
            Self::Restart => status == "Online",
        }
    }

    fn description(self) -> (&'static str, &'static str) {
        match self {
            Self::Open => ("Open", "console panel"),
            Self::Start => ("Start", "launch run"),
            Self::Stop => ("Stop", "shutdown cancel"),
            Self::Restart => ("Restart", "reboot"),
        }
    }
}

struct Item {
    title: String,
    detail: String,
    search: String,
    action: Action,
}
impl Item {
    fn new(title: &str, detail: &str, keywords: &str, action: Action) -> Self {
        Self {
            title: title.into(),
            detail: detail.into(),
            search: format!("{title} {detail} {keywords}").to_lowercase(),
            action,
        }
    }
    fn matches(&self, query: &str) -> bool {
        query
            .split_whitespace()
            .all(|word| self.search.contains(word))
    }
}
fn items(records: &[Value]) -> Vec<Item> {
    let mut list = vec![
        Item::new(
            "Home",
            "Navigate",
            "dashboard overview",
            Action::Page(Page::Dashboard),
        ),
        Item::new(
            "Servers",
            "Navigate",
            "manage list",
            Action::Page(Page::Servers),
        ),
        Item::new(
            "Analytics",
            "Navigate",
            "stats players tps",
            Action::Page(Page::Analytics),
        ),
        Item::new(
            "Settings",
            "Navigate",
            "preferences config theme ngrok",
            Action::Page(Page::Settings),
        ),
        Item::new("Create server", "Action", "add new", Action::Create),
        Item::new(
            "Import ZIP",
            "Action",
            "import server archive",
            Action::Import,
        ),
        Item::new(
            "Open assistant",
            "Action",
            "ai help crash",
            Action::Assistant,
        ),
    ];
    for r in records {
        let id = text(r, "id");
        let name = text(r, "name");
        let status = text(r, "status");
        let detail = format!("{} {} · {status}", text(r, "framework"), text(r, "version"));
        use ServerAction::*;
        for action in [Open, Start, Stop, Restart]
            .into_iter()
            .filter(|a| a.available(status))
        {
            let (verb, keywords) = action.description();
            list.push(Item::new(
                &format!("{verb} {name}"),
                &detail,
                keywords,
                Action::Server(id.into(), action),
            ))
        }
    }
    list
}
struct Commands {
    desktop: WeakEntity<Desktop>,
    query: Entity<InputState>,
    all: Vec<Item>,
    visible: Vec<usize>,
    index: usize,
    scroll: ScrollHandle,
}

impl Desktop {
    pub(super) fn command_shortcut(cx: &mut Context<Self>) -> Subscription {
        let desktop = cx.weak_entity();
        cx.intercept_keystrokes(move |event, w, cx| {
            let k = &event.keystroke;
            if (k.modifiers.control || k.modifiers.platform)
                && !k.modifiers.alt
                && !k.modifiers.shift
                && matches!(k.key.as_str(), "k" | "л")
            {
                if w.has_active_dialog(cx) {
                    return;
                }
                cx.stop_propagation();
                let _ = desktop.update(cx, |this, cx| this.open_commands(w, cx));
            }
        })
    }

    pub(super) fn open_commands(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.closing || w.has_active_dialog(cx) {
            return;
        }
        let desktop = cx.weak_entity();
        let all = items(&self.registry.read(cx).records);
        let query = cx.new(|cx| InputState::new(w, cx).placeholder("Find a server or command"));
        let view = cx.new(|cx: &mut Context<Commands>| {
            cx.subscribe_in(&query, w, |this, _, event, w, cx| match event {
                InputEvent::Change => {
                    let q = this.query.read(cx).value().to_lowercase();
                    this.visible = this
                        .all
                        .iter()
                        .enumerate()
                        .filter(|(_, r)| r.matches(&q))
                        .map(|(i, _)| i)
                        .collect();
                    this.index = 0;
                    this.scroll.set_offset(point(px(0.), px(0.)));
                    cx.notify();
                }
                InputEvent::PressEnter { .. } => this.execute(this.index, w, cx),
                _ => {}
            })
            .detach();
            Commands {
                desktop,
                query: query.clone(),
                visible: (0..all.len()).collect(),
                all,
                index: 0,
                scroll: ScrollHandle::new(),
            }
        });
        w.open_dialog(cx, move |dialog, window, cx| {
            let top = ((window.viewport_size().height - px(480.)) * 0.45).clamp(px(24.), px(160.));
            tray::surface(dialog, window, cx)
                .margin_top(top)
                .close_button(false)
                .child(view.clone())
        });
        cx.defer_in(w, move |_, w, cx| {
            query.update(cx, |field, cx| field.focus(w, cx))
        });
    }

    fn perform(&mut self, action: Action, w: &mut Window, cx: &mut Context<Self>) {
        if self.closing {
            return;
        }
        match action {
            Action::Page(page) => self.navigate(page, w, cx),
            Action::Create => self.fleet.update(cx, |fleet, cx| fleet.begin_create(w, cx)),
            Action::Import => {
                self.navigate(Page::Servers, w, cx);
                self.fleet.update(cx, |fleet, cx| fleet.begin_import(w, cx));
            }
            Action::Assistant => {
                if self.assistant.read(cx).enabled() {
                    self.show_assistant = true;
                } else {
                    self.preferences
                        .update(cx, |view, cx| view.show_assistant_settings(cx));
                    self.navigate(Page::Settings, w, cx);
                }
            }
            Action::Server(id, action) => self.server_action(&id, action, w, cx),
        }
        cx.notify();
    }

    /// A card or command can outlive the status it was rendered with.
    pub(super) fn server_action(
        &mut self,
        id: &str,
        action: ServerAction,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.closing {
            return;
        }
        let Some(record) = self
            .registry
            .read(cx)
            .records
            .iter()
            .find(|r| r["id"] == id)
        else {
            return;
        };
        if !action.available(text(record, "status")) {
            self.reload(cx);
            return;
        }
        let method = match action {
            ServerAction::Open => return self.open_server(id, false, w, cx),
            ServerAction::Start => return self.open_server(id, true, w, cx),
            ServerAction::Stop => "stopServer",
            ServerAction::Restart => "restartServer",
        };
        run(
            self.service.clone(),
            method,
            json!([id]),
            w,
            cx,
            |this, result, _, cx| {
                if let Err(message) = result {
                    this.closing_error = Some(message);
                }
                this.reload(cx);
            },
        );
    }
}

impl Commands {
    fn execute(&mut self, index: usize, w: &mut Window, cx: &mut Context<Self>) {
        let Some(&key) = self.visible.get(index) else {
            return;
        };
        let action = self.all[key].action.clone();
        w.close_dialog(cx);
        let _ = self
            .desktop
            .update(cx, |this, cx| this.perform(action, w, cx));
    }
}
impl Render for Commands {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        let row_height = px(42.);
        let rows = ((w.viewport_size().height - px(205.)) / row_height)
            .floor()
            .clamp(2., 8.);
        let shortcut = |keys: &'static str, action: &'static str| {
            row()
                .gap(px(6.))
                .child(
                    typography(TypeRole::Footnote)
                        .font_weight(FontWeight::MEDIUM)
                        .px(px(6.))
                        .py(px(2.))
                        .rounded(px(5.))
                        .bg(p.panel)
                        .border_1()
                        .border_color(p.border)
                        .child(keys),
                )
                .child(
                    typography(TypeRole::Footnote)
                        .text_color(p.muted)
                        .child(action),
                )
        };
        let mut results = scroll("command-results")
            .flex_none()
            .max_h(row_height * rows)
            .track_scroll(&self.scroll);
        if self.visible.is_empty() {
            results = results.child(
                typography(TypeRole::Subhead)
                    .text_color(p.muted)
                    .p_3()
                    .child("No matching commands"),
            );
        }
        for (i, &key) in self.visible.iter().enumerate() {
            let item = &self.all[key];
            results = results.child(
                row()
                    .id(("command", i))
                    .w_full()
                    .flex_shrink_0()
                    .h(row_height)
                    .px_3()
                    .gap_3()
                    .rounded(px(11.))
                    .cursor_pointer()
                    .bg(if self.index == i {
                        p.accent.opacity(0.10)
                    } else {
                        p.tray
                    })
                    .hover(move |el| el.bg(p.hover))
                    .child(design::glyph(
                        item.action.icon(),
                        if self.index == i { p.accent } else { p.muted },
                        17.,
                    ))
                    .child(
                        typography(TypeRole::RowTitle)
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .child(item.title.clone()),
                    )
                    .child(
                        typography(TypeRole::Footnote)
                            .max_w(px(152.))
                            .truncate()
                            .text_color(p.muted)
                            .child(item.detail.clone()),
                    )
                    .on_click(cx.listener(move |this, _, w, cx| this.execute(i, w, cx))),
            );
        }
        column()
            .w_full()
            .gap_3()
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, _, cx| {
                let count = this.visible.len();
                if count == 0 {
                    return;
                }
                this.index = match event.keystroke.key.as_str() {
                    "up" => (this.index + count - 1) % count,
                    "down" => (this.index + 1) % count,
                    _ => return,
                };
                this.scroll.scroll_to_item(this.index);
                cx.stop_propagation();
                cx.notify();
            }))
            .child(
                Input::new(&self.query)
                    .aria_label("Command palette")
                    .prefix(Icon::new(IconName::Search).text_color(p.muted))
                    .cleanable(true)
                    .h(px(44.))
                    .rounded_full()
                    .bg(p.background),
            )
            .child(results)
            .child(
                row()
                    .gap_4()
                    .pl_1()
                    .child(shortcut("↑ ↓", "Select"))
                    .child(shortcut("Enter", "Run"))
                    .child(shortcut("Esc", "Close")),
            )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[::core::prelude::v1::test]
    fn search_scopes_server_commands_to_the_current_state() {
        let commands = items(&[
            json!({"id":"1","name":"Survival","framework":"Cardboard","status":"Online"}),
            json!({"id":"2","name":"Hub","framework":"Velocity","status":"Offline"}),
        ]);
        for (q, n) in [
            ("reboot survival", 1),
            ("stop hub", 0),
            ("launch velocity", 1),
            ("cardboard console", 1),
            ("settings", 1),
            ("dashboard", 1),
            ("import zip", 1),
            ("create new", 1),
        ] {
            assert_eq!(commands.iter().filter(|i| i.matches(q)).count(), n, "{q}");
        }
    }
}
