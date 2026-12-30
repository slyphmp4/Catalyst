use gpui_kit::{
    component::{
        Disableable,
        button::{Button, ButtonCustomVariant, ButtonVariants},
    },
    prelude::FluentBuilder,
    *,
};
use serde_json::Value;

use super::{
    Desktop, Page, block_icon,
    commands::ServerAction,
    design::{self, Metrics, Palette, TypeRole, column, glyph, row, text, typography},
    motion,
};

pub(super) fn actions(cx: &Context<Desktop>) -> Div {
    row()
        .gap_2()
        .child(
            design::import_button("home-import").on_click(cx.listener(|this, _, w, cx| {
                this.navigate(Page::Servers, w, cx);
                this.fleet.update(cx, |v, cx| v.begin_import(w, cx));
            })),
        )
        .child(
            design::create_button("home-create").on_click(cx.listener(|this, _, w, cx| {
                this.navigate(Page::Servers, w, cx);
                this.fleet.update(cx, |v, cx| v.begin_create(w, cx));
            })),
        )
}

fn welcome(cx: &Context<Desktop>) -> Div {
    let p = Palette::of(cx);
    column()
        .size_full()
        .items_center()
        .justify_center()
        .gap_5()
        .child(
            div()
                .relative()
                .w(px(150.))
                .h(px(100.))
                .child(
                    div()
                        .absolute()
                        .left_0()
                        .top(px(18.))
                        .child(block_icon::block("starter-left", 62.)),
                )
                .child(
                    div()
                        .absolute()
                        .right_0()
                        .top_0()
                        .child(block_icon::block("starter-right", 72.)),
                )
                .child(
                    div()
                        .absolute()
                        .left(px(39.))
                        .bottom_0()
                        .child(block_icon::block("grass", 76.)),
                ),
        )
        .child(
            column()
                .items_center()
                .gap_2()
                .child(typography(TypeRole::Title).child("Create your first server"))
                .child(
                    typography(TypeRole::RowTitle)
                        .text_color(p.muted)
                        .child("Start a new Minecraft world or import a Catalyst backup."),
                ),
        )
        .child(actions(cx))
}

pub(super) fn view(this: &Desktop, window: &mut Window, cx: &mut Context<Desktop>) -> Div {
    let p = Palette::of(cx);
    let registry = this.registry.read(cx);
    let records = &registry.records;
    let short = window.viewport_size().height < px(716.);
    if records.is_empty() && registry.error.is_none() && !registry.loading {
        return welcome(cx);
    }

    let mut body = column()
        .w_full()
        .pt(px(if short { 4. } else { 14. }))
        .gap(px(if short { 10. } else { Metrics::HEADER_GAP }))
        .pb(px(if short { 4. } else { 8. }));
    if let Some(error) = registry.error.clone() {
        body = body.child(
            row()
                .gap_2()
                .child(div().flex_1().min_w_0().child(design::error(error, cx)))
                .child(
                    design::capsule("home-retry")
                        .label("Retry")
                        .disabled(registry.pending)
                        .on_click(cx.listener(|this, _, _, cx| this.reload(cx))),
                ),
        );
    }
    if records.is_empty() {
        if registry.loading {
            body = body.child(
                typography(TypeRole::Subhead)
                    .text_color(p.muted)
                    .child("Loading servers…"),
            );
        }
    } else {
        let cards = records.iter().enumerate().map(|(index, record)| {
            motion::rise(
                SharedString::from(format!("home-card-{}", text(record, "id"))),
                index,
                server_card(record, short, cx),
                cx,
            )
        });
        body = body.child(summary(records, short, cx)).child(
            column()
                .gap(px(if short { 6. } else { 12. }))
                .child(
                    row()
                        .justify_between()
                        .child(typography(TypeRole::Headline).child(if records.len() == 1 {
                            "Your server"
                        } else {
                            "Your servers"
                        }))
                        .child(
                            Button::new("view-servers")
                                .ghost()
                                .rounded_full()
                                .h(px(32.))
                                .px_2()
                                .accessibility_label("Manage all servers")
                                .child(
                                    row()
                                        .gap_1()
                                        .child(
                                            typography(TypeRole::Subhead)
                                                .font_weight(FontWeight::MEDIUM)
                                                .text_color(p.muted)
                                                .child(if records.len() == 1 {
                                                    "Manage"
                                                } else {
                                                    "Manage all"
                                                }),
                                        )
                                        .child(glyph("icons/chevron-right.svg", p.muted, 15.)),
                                )
                                .on_click(cx.listener(|this, _, w, cx| {
                                    this.navigate(Page::Servers, w, cx)
                                })),
                        ),
                )
                .child(
                    div()
                        .grid()
                        .grid_cols(if records.len() == 1 { 1 } else { 2 })
                        .gap(px(if short { 10. } else { 14. }))
                        .children(cards),
                ),
        );
    }
    design::faded(
        design::scroll("family-home").child(body),
        &design::scroll_handle("home", window, cx),
        cx,
    )
}

struct Summary {
    online: usize,
    players: Option<u64>,
    heap_mb: Option<u64>,
}

impl Summary {
    fn new(records: &[Value]) -> Self {
        let mut total = Self {
            online: 0,
            players: Some(0),
            heap_mb: Some(0),
        };
        for record in records.iter().filter(|r| text(r, "status") == "Online") {
            total.online += 1;
            total.heap_mb = total
                .heap_mb
                .and_then(|mb| mb.checked_add(record["ramMB"].as_u64()?));
            // An online proxy can be relaying the same players as its backends.
            if text(record, "framework") != "Velocity" {
                total.players = total
                    .players
                    .and_then(|n| n.checked_add(design::player_count(record)?));
            }
        }
        total
    }
}

fn summary(records: &[Value], short: bool, cx: &Context<Desktop>) -> Div {
    let p = Palette::of(cx);
    let total = Summary::new(records);
    let metric = |icon, label: &'static str, value: Div| {
        row()
            .flex_1()
            .min_w_0()
            .pl(px(if short { 18. } else { 24. }))
            .gap(px(if short { 12. } else { 16. }))
            .child(glyph(icon, p.accent, 22.))
            .child(
                column()
                    .gap(px(2.))
                    .child(
                        typography(TypeRole::Subhead)
                            .text_color(p.muted)
                            .child(label),
                    )
                    .child(value),
            )
    };
    let divider = || div().w(px(1.)).h(px(36.)).bg(p.border);
    let online = if cx.reduce_motion() {
        typography(TypeRole::Stat)
            .child(total.online.to_string())
            .into_any_element()
    } else {
        motion::count(total.online).into_any_element()
    };
    row()
        .rounded(px(Metrics::CARD_RADIUS))
        .bg(p.panel)
        .py(px(if short { 8. } else { 18. }))
        .child(metric(
            "icons/server.svg",
            "Servers online",
            row().gap_1().child(online).child(
                typography(TypeRole::Stat)
                    .text_color(p.muted)
                    .child(format!("/ {}", records.len())),
            ),
        ))
        .child(divider())
        .child(metric(
            "icons/users.svg",
            "Players on game servers",
            typography(TypeRole::Stat)
                .child(total.players.map_or_else(|| "—".into(), |n| n.to_string())),
        ))
        .child(divider())
        .child(metric(
            "icons/memory-stick.svg",
            "Allocated RAM",
            typography(TypeRole::Stat).child(total.heap_mb.map_or_else(|| "—".into(), design::ram)),
        ))
}

fn server_card(record: &Value, short: bool, cx: &Context<Desktop>) -> Div {
    let p = Palette::of(cx);
    let id = text(record, "id").to_owned();
    let name = text(record, "name");
    let status = text(record, "status");
    let online = status == "Online";
    let caption = format!("{} {}", text(record, "framework"), text(record, "version"));
    let inset = if short { 9. } else { 16. };
    let open = id.clone();
    let detail = |icon, label: String| {
        row()
            .min_w_0()
            .gap(px(6.))
            .child(glyph(icon, p.muted, 15.))
            .child(
                typography(TypeRole::Footnote)
                    .text_color(p.muted)
                    .truncate()
                    .child(label),
            )
    };

    // Let wheel input reach the grid, but block clicks on the corner control
    // from reaching the open-server button underneath it.
    div()
        .relative()
        .min_w_0()
        .child(
            Button::new(SharedString::from(format!("home-server-{id}")))
                .custom(
                    ButtonCustomVariant::new(cx)
                        .color(p.panel)
                        .hover(p.hover)
                        .active(p.selected)
                        .foreground(p.text),
                )
                .bg(p.panel)
                .h_auto()
                .w_full()
                .px_4()
                .py(px(inset))
                .rounded(px(Metrics::CARD_RADIUS))
                .accessibility_label(format!("Open {name}, {caption}, {status}"))
                .when(name.chars().count() > 22, |b| b.tooltip(name.to_owned()))
                .on_click(cx.listener(move |this, _, w, cx| {
                    this.server_action(&open, ServerAction::Open, w, cx)
                }))
                .child(
                    column()
                        .w_full()
                        .min_w_0()
                        .gap(px(if short { 4. } else { 16. }))
                        .child(
                            row()
                                .w_full()
                                .gap_3()
                                .min_w_0()
                                .child(design::server_icon(
                                    record,
                                    if short { 38. } else { 44. },
                                    cx,
                                ))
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
                                                .child(name.to_owned()),
                                        )
                                        .child(
                                            typography(TypeRole::Footnote)
                                                .text_color(p.muted)
                                                .max_w_full()
                                                .truncate()
                                                .child(caption),
                                        ),
                                )
                                .child(design::status_pill(status, cx)),
                        )
                        .child(
                            row()
                                .w_full()
                                .min_w_0()
                                .h(px(34.))
                                .pr(px(94.))
                                .gap_4()
                                .when_some(record["ramMB"].as_u64(), |el, n| {
                                    el.child(detail("icons/memory-stick.svg", design::ram(n)))
                                })
                                .when_some(design::players_label(record), |el, players| {
                                    el.child(detail("icons/users.svg", players))
                                }),
                        ),
                ),
        )
        .when(online || design::can_start(status), |card| {
            let action = if online {
                ServerAction::Stop
            } else {
                ServerAction::Start
            };
            card.child(
                div()
                    .absolute()
                    .right(px(16.))
                    .bottom(px(inset))
                    .block_mouse_except_scroll()
                    .child(
                        design::power_button(
                            SharedString::from(format!("home-power-{id}")),
                            name,
                            online,
                            cx,
                        )
                        .on_click(
                            cx.listener(move |this, _, w, cx| {
                                this.server_action(&id, action, w, cx)
                            }),
                        ),
                    ),
            )
        })
}

#[cfg(test)]
mod tests {
    use super::Summary;
    use serde_json::json;

    #[test]
    fn online_proxies_contribute_heap_but_do_not_duplicate_players() {
        let total = Summary::new(&[
            json!({"status":"Online","framework":"Paper","players":"14/50","ramMB":6144}),
            json!({"status":"Online","framework":"Purpur","players":"7 / 20","ramMB":4096}),
            json!({"status":"Online","framework":"Velocity","players":"21/50","ramMB":1024}),
            json!({"status":"Offline","players":"3/20","ramMB":4096}),
            json!({"status":"Starting","players":"1/20","ramMB":2048}),
        ]);
        assert_eq!(total.online, 3);
        assert_eq!(total.players, Some(21));
        assert_eq!(total.heap_mb, Some(11264));
    }

    #[test]
    fn unavailable_values_are_distinct_from_an_idle_fleet() {
        let remote = Summary::new(&[json!({"status":"Online","players":"?"})]);
        assert_eq!(remote.players, None);
        assert_eq!(remote.heap_mb, None);
        let idle = Summary::new(&[json!({"status":"Offline"})]);
        assert_eq!(idle.players, Some(0));
        assert_eq!(idle.heap_mb, Some(0));
    }
}
