use gpui_kit::{
    component::button::{Button, ButtonCustomVariant, ButtonVariants},
    prelude::FluentBuilder,
    *,
};
use serde_json::Value;

use super::{
    Desktop, Page,
    design::{self, Metrics, Palette, TypeRole, capsule, column, row, text, typography},
    motion,
};

/// Keep the summary, the server grid and both entry points in the same column.
pub(super) fn view(
    this: &Desktop,
    window: &mut Window,
    cx: &mut Context<Desktop>,
) -> impl IntoElement {
    let p = Palette::of(cx);
    let registry = this.registry.read(cx);
    let count = registry.records.len();
    // At the minimum height keep two rows and both actions above the dock.
    // Keep the text, hit areas and horizontal grid identical at both sizes.
    let short = window.viewport_size().height < px(665.);
    let loading = registry.loading;
    let error = registry.error.clone();
    let cards = registry.records.iter().enumerate().map(|(index, record)| {
        motion::rise(
            SharedString::from(format!("home-card-{}", text(record, "id"))),
            index,
            server_card(record, short, cx),
        )
    });
    let servers = if !loading && error.is_none() && count == 0 {
        column()
            .items_center()
            .gap(px(14.))
            .py(px(40.))
            .rounded(px(20.))
            .bg(p.panel)
            .child(
                div()
                    .size(px(52.))
                    .rounded(px(16.))
                    .bg(p.control)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(
                        gpui_kit::component::Icon::new(gpui_kit::assets::IconName::Server)
                            .text_color(p.muted)
                            .size(px(22.)),
                    ),
            )
            .child(
                column()
                    .items_center()
                    .gap_1()
                    .child(typography(TypeRole::Label).child("No servers yet"))
                    .child(
                        typography(TypeRole::Subhead)
                            .text_color(p.muted)
                            .child("Create your first server to get started."),
                    ),
            )
            .child(
                capsule("home-create")
                    .primary()
                    .label("Create server")
                    .on_click(cx.listener(|this, _, w, cx| {
                        this.navigate(Page::Servers, w, cx);
                        this.fleet.update(cx, |v, cx| v.begin_create(w, cx));
                    })),
            )
    } else {
        column()
            .gap(px(if short { 8. } else { 12. }))
            .child(section_title("Servers", p))
            .when(loading && count == 0, |el| {
                el.child(
                    div()
                        .h(px(96.))
                        .rounded(px(Metrics::CARD_RADIUS))
                        .bg(p.panel),
                )
            })
            .child(div().grid().grid_cols(2).gap_3().children(cards))
    };
    let summary = (count > 0).then(|| summary(&registry.records, short, cx));
    let actions = (count > 0).then(|| quick_actions(short, cx));
    design::faded(
        design::scroll("family-home").child(
            column()
                .w_full()
                .pt(px(if short { 8. } else { 12. }))
                .gap(px(if short { 16. } else { 24. }))
                .pb(px(if short { 12. } else { Metrics::PAGE_INSET }))
                .when_some(error, |ui, e| {
                    ui.child(design::error(e, cx)).child(
                        Button::new("home-retry")
                            .ghost()
                            .label("Retry")
                            .on_click(cx.listener(|this, _, _, cx| this.reload(cx))),
                    )
                })
                .children(summary)
                .child(servers)
                .children(actions),
        ),
        &design::scroll_handle("home", window, cx),
        cx,
    )
}

/// The animated count and total share a tile. Read each record only once and
/// avoid allocating an extra list of online servers on every animation frame.
fn summary(records: &[Value], short: bool, cx: &Context<Desktop>) -> Div {
    let p = Palette::of(cx);
    let mut online = 0;
    let mut players = 0_u64;
    let mut memory = 0_u64;
    for record in records.iter().filter(|r| text(r, "status") == "Online") {
        online += 1;
        if let Some(n) = text(record, "players")
            .split('/')
            .next()
            .and_then(|n| n.trim().parse::<u64>().ok())
        {
            players = players.saturating_add(n);
        }
        memory = memory.saturating_add(record["ramMB"].as_u64().unwrap_or_default());
    }
    let tile = |label: &'static str, value: AnyElement| {
        column()
            .flex_1()
            .min_w_0()
            .gap(px(6.))
            .px_4()
            .py(px(if short { 8. } else { 12. }))
            .rounded(px(Metrics::CARD_RADIUS))
            .bg(p.panel)
            .child(
                typography(TypeRole::Subhead)
                    .text_color(p.muted)
                    .child(label),
            )
            .child(value)
    };
    row()
        .gap_3()
        .child(tile(
            "Servers online",
            row()
                .gap_1()
                .child(motion::count(online))
                .child(
                    typography(TypeRole::Stat)
                        .text_color(p.muted)
                        .child(format!("/ {}", records.len())),
                )
                .into_any_element(),
        ))
        .child(tile(
            "Players online",
            typography(TypeRole::Stat)
                .child(players.to_string())
                .into_any_element(),
        ))
        .child(tile(
            "Reserved memory",
            typography(TypeRole::Stat)
                .child(design::size(memory.saturating_mul(1024 * 1024)))
                .into_any_element(),
        ))
}

/// The two ways to add a server, kept on the home page so they're one click away.
fn quick_actions(short: bool, cx: &Context<Desktop>) -> Div {
    let p = Palette::of(cx);
    let action = |id: &'static str, title: &'static str, detail: &'static str| {
        Button::new(id)
            .custom(
                ButtonCustomVariant::new(cx)
                    .color(p.panel)
                    .hover(p.hover)
                    .active(p.selected)
                    .foreground(p.text),
            )
            .flex_1()
            .h_auto()
            .px_4()
            .py(px(if short { 10. } else { 16. }))
            .rounded(px(Metrics::CARD_RADIUS))
            .child(
                row()
                    .w_full()
                    .gap_2()
                    .child(
                        column()
                            .flex_1()
                            .min_w_0()
                            .items_start()
                            .gap(px(3.))
                            .child(typography(TypeRole::RowTitle).child(title))
                            .child(
                                typography(TypeRole::Subhead)
                                    .truncate()
                                    .text_color(p.muted)
                                    .child(detail),
                            ),
                    )
                    .child(
                        svg()
                            .path("icons/chevron-right.svg")
                            .size(px(18.))
                            .text_color(p.muted),
                    ),
            )
    };
    column()
        .gap_3()
        .when(!short, |el| el.child(section_title("Add a server", p)))
        .child(
            row()
                .gap_3()
                .child(
                    action("home-new", "New server", "Paper, Fabric, Vanilla and more").on_click(
                        cx.listener(|this, _, w, cx| {
                            this.navigate(Page::Servers, w, cx);
                            this.fleet.update(cx, |v, cx| v.begin_create(w, cx));
                        }),
                    ),
                )
                .child(
                    action("home-import", "Import server", "From a Catalyst ZIP export").on_click(
                        cx.listener(|this, _, w, cx| {
                            this.navigate(Page::Servers, w, cx);
                            this.fleet.update(cx, |v, cx| v.begin_import(w, cx));
                        }),
                    ),
                ),
        )
}

fn section_title(title: &'static str, p: Palette) -> Div {
    typography(TypeRole::Label)
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(p.text)
        .child(title)
}

/// One server as a card: the whole card opens it, the corner button starts or stops it.
fn server_card(record: &Value, short: bool, cx: &Context<Desktop>) -> Div {
    let p = Palette::of(cx);
    let id = text(record, "id").to_owned();
    let name = text(record, "name").to_owned();
    let status = text(record, "status");
    let online = status == "Online";
    let idle = matches!(status, "Offline" | "Idle");
    let caption = format!("{} {}", text(record, "framework"), text(record, "version"));
    let players = online.then(|| text(record, "players").replace(' ', ""));
    let inset = if short { 10. } else { 16. };
    let process = id.clone();
    let open = id.clone();
    div()
        .child(
            Button::new(SharedString::from(format!("home-server-{id}")))
                .custom(
                    ButtonCustomVariant::new(cx)
                        .color(p.panel)
                        .hover(p.hover)
                        .active(p.secondary)
                        .foreground(p.text),
                )
                .rounded(px(Metrics::CARD_RADIUS))
                .w_full()
                .h_auto()
                .px_4()
                .py(px(inset))
                .accessibility_label(format!("Open {name}"))
                .on_click(cx.listener(move |this, _, w, cx| this.open_server(&open, false, w, cx)))
                .child(
                    column()
                        .w_full()
                        .gap(px(if short { 8. } else { 16. }))
                        .child(
                            row()
                                .w_full()
                                .gap_3()
                                .min_w_0()
                                .when(idle || online, |header| header.pr(px(84.)))
                                .child(design::server_icon(record, 40., cx))
                                .child(
                                    column()
                                        .flex_1()
                                        .min_w_0()
                                        .items_start()
                                        .gap(px(2.))
                                        .child(
                                            typography(TypeRole::RowTitle)
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .max_w_full()
                                                .truncate()
                                                .child(name),
                                        )
                                        .child(
                                            typography(TypeRole::Footnote)
                                                .text_color(p.muted)
                                                .max_w_full()
                                                .truncate()
                                                .child(caption),
                                        ),
                                ),
                        )
                        .child(
                            row()
                                .w_full()
                                .justify_between()
                                .child(design::status_pill(status, cx))
                                .children(players.map(|players| {
                                    typography(TypeRole::Footnote)
                                        .text_color(p.muted)
                                        .child(format!("{players} players"))
                                })),
                        ),
                ),
        )
        .relative()
        .child(
            div()
                .absolute()
                .top(px(inset + (40. - 34.) / 2.))
                .right(px(16.))
                .when(idle, |ui| {
                    ui.child(
                        Button::new(SharedString::from(format!("start-{process}")))
                            .primary()
                            .rounded_full()
                            .h(px(34.))
                            .w(px(72.))
                            .px_0()
                            .label("Start")
                            .on_click(cx.listener({
                                let process = process.clone();
                                move |this, _, w, cx| this.open_server(&process, true, w, cx)
                            })),
                    )
                })
                .when(online, |ui| {
                    ui.child(
                        Button::new(SharedString::from(format!("stop-{process}")))
                            .custom(
                                ButtonCustomVariant::new(cx)
                                    .color(p.control)
                                    .hover(p.danger.opacity(0.2))
                                    .active(p.danger.opacity(0.3))
                                    .foreground(p.text),
                            )
                            .rounded_full()
                            .h(px(34.))
                            .w(px(72.))
                            .px_0()
                            .label("Stop")
                            .on_click(cx.listener(move |this, _, w, cx| {
                                super::run(
                                    this.service.clone(),
                                    "stopServer",
                                    serde_json::json!([process]),
                                    w,
                                    cx,
                                    |this, result, _, _| {
                                        if let Err(error) = result {
                                            this.closing_error = Some(error);
                                        }
                                    },
                                );
                            })),
                    )
                }),
        )
}
