use gpui_kit::{
    component::{
        Selectable,
        button::{Button, ButtonCustomVariant, ButtonVariants},
        menu::{DropdownMenu, PopupMenuItem},
    },
    prelude::FluentBuilder,
    *,
};

use super::{
    Desktop, Page, Tab, dashboard,
    design::{self, Metrics, PageLayout, Palette, TypeRole, column, glyph, row, text, typography},
    motion,
};

impl Render for Desktop {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        let content = match self.page {
            Page::Dashboard => dashboard::view(self, w, cx).into_any_element(),
            Page::Servers => self.fleet.clone().into_any_element(),
            Page::Server => self.server_page(w, cx).into_any_element(),
            Page::Analytics => self.analytics_page(cx).into_any_element(),
            Page::Settings => self.preferences.clone().into_any_element(),
        };
        let notice = self.preferences.read(cx).update_notice(cx);
        let page = motion::selection("main-page", self.page as usize, w, cx);
        let stage = page.page(column().flex_1().min_h_0().min_w_0().overflow_hidden());
        let assistant_on = self.assistant.read(cx).enabled();
        let assistant = motion::selection(
            "assistant-width",
            usize::from(self.show_assistant && assistant_on),
            w,
            cx,
        );
        let layout = PageLayout::new(
            w.viewport_size().width,
            if assistant_on { assistant.position } else { 0. },
        );
        if assistant_on && self.show_assistant {
            let detail = self.page_detail(cx);
            self.assistant.update(cx, |view, _| view.set_detail(detail));
        }
        column()
            .size_full()
            .overflow_hidden()
            .bg(p.background)
            .text_color(p.text)
            .child(super::smooth::layer(cx.reduce_motion(), layout))
            .on_mouse_down(
                MouseButton::Navigate(NavigationDirection::Back),
                cx.listener(|this, _, w, cx| this.go(true, w, cx)),
            )
            .on_mouse_down(
                MouseButton::Navigate(NavigationDirection::Forward),
                cx.listener(|this, _, w, cx| this.go(false, w, cx)),
            )
            .child(self.toolbar(layout, w.viewport_size().height < px(610.), cx))
            .child(
                row()
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .min_w_0()
                    .items_stretch()
                    .overflow_hidden()
                    .child(
                        column()
                            .flex_1()
                            .min_w_0()
                            .min_h_0()
                            .px(px(Metrics::PAGE_INSET))
                            .when_some(notice, |ui, n| ui.child(div().py_2().child(n)))
                            .when_some(self.closing_error.clone(), |ui, e| {
                                ui.child(div().py_2().child(design::error(e, cx)))
                            })
                            .child(
                                column()
                                    .flex_1()
                                    .min_h_0()
                                    .w_full()
                                    .max_w(px(Metrics::FRAME))
                                    .mx_auto()
                                    .child(stage.child(content)),
                            ),
                    )
                    .when(layout.sidebar > Pixels::ZERO, |ui| {
                        // Only the viewport changes width. Keep the conversation at
                        // its final line length so text doesn't rewrap on every frame.
                        ui.child(
                            column()
                                .w(layout.sidebar)
                                .min_w_0()
                                .overflow_hidden()
                                .max_w_full()
                                .h_full()
                                .min_h_0()
                                .when(layout.overlay, |ui| {
                                    ui.absolute().right_0().bottom_0().top_0().occlude()
                                })
                                .flex_shrink_0()
                                .child(
                                    column()
                                        .w(px(PageLayout::SIDEBAR))
                                        .h_full()
                                        .min_h_0()
                                        .border_l_1()
                                        .border_color(p.border)
                                        .bg(p.tray)
                                        .child(self.assistant.clone()),
                                ),
                        )
                    }),
            )
            .child(self.dock(w, cx))
            .child(super::smooth::autoscroll::marker(p.tray, p.text))
            .when(self.closing, |tree| tree.child(self.closing_screen(cx)))
    }
}

impl Desktop {
    fn toolbar(&self, layout: PageLayout, compact: bool, cx: &mut Context<Self>) -> Div {
        let p = Palette::of(cx);
        let dashboard = self.page == Page::Dashboard;
        // Home actions follow the content edge, while the assistant toggle
        // keeps its position at the outside edge of the window.
        let action_margin = if layout.overlay {
            px(0.)
        } else {
            (layout.sidebar + layout.left - layout.right - px(Metrics::NAV_HEIGHT + 12.))
                .max(px(0.))
        };
        let left = if self.page == Page::Server {
            div().into_any_element()
        } else if dashboard {
            row()
                .gap(px(14.))
                .child(
                    img(super::assets::MARK)
                        .size(px(Metrics::AVATAR_SIZE))
                        .flex_shrink_0(),
                )
                .child(typography(TypeRole::PageTitle).child("Catalyst"))
                .into_any_element()
        } else {
            div().w(px(Metrics::NAV_HEIGHT)).into_any_element()
        };
        row()
            .h(px(if dashboard && compact {
                58.
            } else if dashboard {
                72.
            } else if self.assistant.read(cx).enabled() {
                56.
            } else if self.page == Page::Server {
                20.
            } else {
                28.
            }))
            .pt(px(if compact { 6. } else { 12. }))
            .flex_shrink_0()
            .pl(layout.left)
            .pr(layout.right)
            .child(
                row()
                    .w_full()
                    .gap_3()
                    .child(left)
                    .child(div().flex_1())
                    .when(
                        dashboard && !self.registry.read(cx).records.is_empty(),
                        |bar| bar.child(dashboard::actions(cx).mr(action_margin)),
                    )
                    .when(self.assistant.read(cx).enabled(), |bar| {
                        bar.child(
                            glyph_button(
                                "open-assistant",
                                "Assistant",
                                if self.show_assistant {
                                    "icons/message-circle-filled.svg"
                                } else {
                                    "icons/message-circle.svg"
                                },
                                if self.show_assistant { p.text } else { p.muted },
                                Metrics::NAV_HEIGHT,
                            )
                            .selected(self.show_assistant)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.show_assistant = !this.show_assistant;
                                cx.notify();
                            })),
                        )
                    }),
            )
    }

    /// The page switcher: a floating pill with an icon and a label per page, so the
    /// current page reads at a glance instead of relying on icon tint alone.
    fn dock(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        const SLOT: f32 = 108.;
        const GAP: f32 = 4.;
        let current = if self.page == Page::Server {
            Page::Servers
        } else {
            self.page
        };
        let glide = motion::selection("page-dock", current as usize, window, cx);
        let p = Palette::of(cx);
        row()
            .justify_center()
            .bg(p.background)
            .pt(px(6.))
            .pb(px(14.))
            .flex_shrink_0()
            .child(
                row()
                    .relative()
                    .gap(px(GAP))
                    .p(px(GAP))
                    .rounded_full()
                    .bg(p.panel)
                    .border_1()
                    .border_color(p.border)
                    .child(
                        div()
                            .absolute()
                            .top(px(GAP))
                            .left(px(GAP + (SLOT + GAP) * glide.position))
                            .w(px(SLOT))
                            .h(px(38.))
                            .rounded_full()
                            .bg(p.raised)
                            .border_1()
                            .border_color(p.border),
                    )
                    .children(
                        [
                            (
                                Page::Dashboard,
                                "nav-dashboard",
                                "Home",
                                "icons/house.svg",
                                "icons/house-filled.svg",
                            ),
                            (
                                Page::Servers,
                                "nav-servers",
                                "Servers",
                                "icons/server.svg",
                                "icons/server-filled.svg",
                            ),
                            (
                                Page::Analytics,
                                "nav-analytics",
                                "Analytics",
                                "icons/chart-no-axes-column.svg",
                                "icons/chart-filled.svg",
                            ),
                            (
                                Page::Settings,
                                "nav-settings",
                                "Settings",
                                "icons/settings.svg",
                                "icons/settings-filled.svg",
                            ),
                        ]
                        .into_iter()
                        .map(|(page, id, label, outline, filled)| {
                            let active = page == current;
                            let ink = motion::mix(p.muted, p.text, glide.emphasis(page as usize));
                            Button::new(id)
                                .custom(
                                    ButtonCustomVariant::new(cx)
                                        .color(transparent_black())
                                        .hover(if active {
                                            transparent_black()
                                        } else {
                                            p.hover.opacity(0.55)
                                        })
                                        .active(p.selected.opacity(0.6))
                                        .foreground(ink),
                                )
                                .compact()
                                .h(px(38.))
                                .w(px(SLOT))
                                .px_0()
                                .rounded_full()
                                .accessibility_label(label)
                                .aria_selected(active)
                                .child(
                                    row()
                                        .gap(px(8.))
                                        .child(glyph(
                                            if active { filled } else { outline },
                                            ink,
                                            17.,
                                        ))
                                        .child(
                                            typography(TypeRole::Footnote)
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(ink)
                                                .child(label),
                                        ),
                                )
                                .on_click(
                                    cx.listener(move |this, _, w, cx| this.navigate(page, w, cx)),
                                )
                        }),
                    )
                    .child(
                        Button::new("commands")
                            .ghost()
                            .rounded_full()
                            .size(px(38.))
                            .p_0()
                            .icon(
                                gpui_kit::component::Icon::new(
                                    gpui_kit::component::IconName::Search,
                                )
                                .size_4()
                                .text_color(p.muted),
                            )
                            .accessibility_label("Command palette")
                            .tooltip("Commands (Ctrl+K)")
                            .on_click(cx.listener(|this, _, w, cx| this.open_commands(w, cx))),
                    ),
            )
    }

    fn server_page(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let Some(server) = &self.server else {
            return column().child("Server not found");
        };
        let p = Palette::of(cx);
        let framework = text(server.overview.read(cx).record(), "framework").to_owned();
        let visible = |tab: &Tab| match tab {
            Tab::Network => framework == "Velocity",
            Tab::Plugins => framework == "Cardboard",
            Tab::Analytics => framework != "Velocity",
            Tab::Content => framework != "Vanilla",
            _ => true,
        };
        let tabs = Tab::ALL.into_iter().filter(visible);
        let count = tabs.clone().count();
        let current = tabs.clone().position(|tab| tab == server.tab).unwrap_or(0);
        let frame = motion::selection(("server-tabs", count), current, window, cx);
        let record = server.overview.read(cx).record();
        let pane = match server.tab {
            Tab::Overview => server.overview.clone().into_any_element(),
            Tab::Files => server.files.clone().into_any_element(),
            Tab::Properties => server.properties.clone().into_any_element(),
            Tab::Settings => server.admin.clone().into_any_element(),
            Tab::Network => self.network_panel(server, record, cx).into_any_element(),
            Tab::Plugins => server.plugins.as_ref().map_or_else(
                || div().into_any_element(),
                |v| v.clone().into_any_element(),
            ),
            Tab::Content => server.catalog.as_ref().map_or_else(
                || div().into_any_element(),
                |v| v.clone().into_any_element(),
            ),
            Tab::Analytics => server.analytics.as_ref().map_or_else(
                || div().into_any_element(),
                |v| v.clone().into_any_element(),
            ),
        };
        column()
            .size_full()
            .min_w_0()
            .min_h_0()
            .gap(px(Metrics::GRID_GUTTER))
            .child(
                row()
                    .gap(px(6.))
                    .min_w_0()
                    .flex_shrink_0()
                    .child(
                        glyph_button(
                            "back-servers",
                            "Back to servers",
                            "icons/chevron-left.svg",
                            p.text,
                            Metrics::NAV_HEIGHT,
                        )
                        .on_click(
                            cx.listener(|this, _, w, cx| this.navigate(Page::Servers, w, cx)),
                        ),
                    )
                    .child(design::server_icon(record, 44., cx))
                    .child(
                        column()
                            .min_w_0()
                            .gap(px(2.))
                            .child(
                                row()
                                    .min_w_0()
                                    .gap_2()
                                    .child(
                                        typography(TypeRole::Headline)
                                            .min_w_0()
                                            .truncate()
                                            .child(text(record, "name").to_owned()),
                                    )
                                    .child(design::status_pill(text(record, "status"), cx)),
                            )
                            .child(typography(TypeRole::Footnote).text_color(p.muted).child(
                                format!(
                                    "{} {}",
                                    text(record, "framework"),
                                    text(record, "version")
                                ),
                            )),
                    ),
            )
            .child(
                row()
                    .relative()
                    .flex_shrink_0()
                    .border_b_1()
                    .border_color(p.border)
                    .children(tabs.enumerate().map(|(index, tab)| {
                        let label = tab.label(&framework);
                        let selected = server.tab == tab;
                        Button::new(("server-tab", tab as usize))
                            .ghost()
                            .label(label)
                            .aria_selected(selected)
                            .rounded(px(10.))
                            .flex_1()
                            .min_w_0()
                            .px_0()
                            .h(px(Metrics::NAV_HEIGHT))
                            .text_size(px(15.))
                            .custom(
                                ButtonCustomVariant::new(cx)
                                    .color(transparent_black())
                                    .hover(p.panel)
                                    .active(p.hover)
                                    .foreground(motion::mix(
                                        p.muted,
                                        p.text,
                                        frame.emphasis(index),
                                    )),
                            )
                            .on_click(cx.listener(move |this, _, w, cx| this.tab(tab, w, cx)))
                    }))
                    // The marker follows only visible tabs. Fractional lengths keep
                    // the centre aligned while resizing or opening the assistant.
                    .child(
                        div()
                            .absolute()
                            .bottom(px(-1.))
                            .left(relative((frame.position + 0.27) / count as f32))
                            .w(relative(0.46 / count as f32))
                            .h(px(3.))
                            .rounded_full()
                            .bg(p.accent),
                    ),
            )
            .child(
                column()
                    .flex_1()
                    .min_h_0()
                    .min_w_0()
                    .overflow_hidden()
                    .child(
                        frame
                            .panel(column().flex_1().min_h_0().min_w_0())
                            .child(pane),
                    ),
            )
    }

    fn analytics_page(&self, cx: &Context<Self>) -> Div {
        let p = Palette::of(cx);
        let registry = self.registry.read(cx);
        let pane = column().size_full().min_h_0().gap(px(Metrics::GRID_GUTTER));
        let header = row()
            .justify_between()
            .flex_shrink_0()
            .child(typography(TypeRole::PageTitle).child("Analytics"));
        let Some((id, view)) = &self.standalone else {
            let pane = pane.child(header);
            if let Some(error) = &registry.error {
                return pane
                    .child(design::notice(error.clone(), p.danger, cx))
                    .child(
                        row().child(
                            design::capsule("analytics-retry")
                                .label("Retry")
                                .on_click(cx.listener(|this, _, _, cx| this.reload(cx))),
                        ),
                    );
            }
            if registry.loading {
                return pane.child(
                    typography(TypeRole::Subhead)
                        .text_color(p.muted)
                        .child("Loading servers…"),
                );
            }
            return pane.child(
                column()
                    .items_center()
                    .gap_3()
                    .py_10()
                    .rounded(px(Metrics::CARD_RADIUS))
                    .bg(p.panel)
                    .child(glyph("icons/chart-no-axes-column.svg", p.muted, 28.))
                    .child(typography(TypeRole::Headline).child("No analytics yet"))
                    .child(typography(TypeRole::Subhead).text_color(p.muted).child(
                        "Create a Paper, Purpur or Cardboard server to track player activity.",
                    ))
                    .child(
                        design::create_button("analytics-create").on_click(cx.listener(
                            |this, _, w, cx| {
                                this.navigate(Page::Servers, w, cx);
                                this.fleet.update(cx, |v, cx| v.begin_create(w, cx));
                            },
                        )),
                    ),
            );
        };
        // A wrapping list of server names could take up the entire viewport.
        // Read the choices when opening the menu and recheck the id on selection.
        let name = registry
            .records
            .iter()
            .find(|r| text(r, "id") == id)
            .map_or("Select server", |r| text(r, "name"));
        let target = cx.weak_entity();
        let picker = design::capsule("analytics-server")
            .accessibility_label(format!("Analytics for {name}. Select server"))
            .child(
                row()
                    .gap_2()
                    .min_w_0()
                    .max_w(px(280.))
                    .child(glyph("icons/server.svg", p.muted, 17.))
                    .child(
                        typography(TypeRole::Button)
                            .min_w_0()
                            .truncate()
                            .child(name.to_owned()),
                    )
                    .child(glyph("icons/chevron-down.svg", p.muted, 16.)),
            )
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, cx| {
                let Some(desktop) = target.upgrade() else {
                    return menu;
                };
                let this = desktop.read(cx);
                let mut menu = menu
                    .accessibility_label("Select server")
                    .min_w(px(240.))
                    .max_w(px(360.))
                    .scrollable(true);
                for record in &this.registry.read(cx).records {
                    let id = text(record, "id").to_owned();
                    let checked = this
                        .standalone
                        .as_ref()
                        .is_some_and(|(current, _)| *current == id);
                    let target = target.clone();
                    let label = format!("{} · {}", text(record, "name"), text(record, "framework"));
                    menu = menu.item(PopupMenuItem::new(label).checked(checked).on_click(
                        move |_, w, cx| {
                            let _ = target.update(cx, |this, cx| {
                                let record = this
                                    .registry
                                    .read(cx)
                                    .records
                                    .iter()
                                    .find(|r| text(r, "id") == id)
                                    .cloned();
                                if let Some(record) = record {
                                    this.select_analytics(record, w, cx);
                                }
                            });
                        },
                    ));
                }
                menu
            });
        pane.child(header.child(picker))
            .child(column().flex_1().min_h_0().child(view.clone()))
    }
}

fn glyph_button(
    id: &'static str,
    label: &'static str,
    icon: &'static str,
    color: Hsla,
    width: f32,
) -> Button {
    Button::new(id)
        .ghost()
        .compact()
        .w(px(width))
        .h(px(Metrics::NAV_HEIGHT))
        .rounded_full()
        .child(glyph(icon, color, 24.))
        .accessibility_label(label)
        .tooltip(label)
}
