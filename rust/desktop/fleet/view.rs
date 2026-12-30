use gpui_kit::component::{
    Disableable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
};

use super::*;
use crate::desktop::design::{self, capsule, column, row, scroll, status_pill, typography};

impl Fleet {
    fn server_row(&self, record: &Value, p: Palette, cx: &Context<Self>) -> Div {
        let id = SharedString::from(text(record, "id").to_owned());
        let name = text(record, "name");
        let status = text(record, "status");
        let online = status == "Online";
        let players = design::players_label(record);
        let mut metadata = format!("{} {}", text(record, "framework"), text(record, "version"));
        if let Some(mb) = record["ramMB"].as_u64() {
            metadata.push_str(&format!(" · {} RAM", design::ram(mb)));
        }
        if let Some(alias) = record["proxyLink"]["alias"].as_str() {
            metadata.push_str(&format!("  ↗  {alias}"));
        }
        let open_id = id.clone();
        let process_id = id.clone();
        let view = cx.weak_entity();
        let actions_name = SharedString::from(name.to_owned());
        row()
            .min_h(px(Metrics::ROW_PITCH))
            .gap_2()
            .pr_2()
            .child(
                Button::new((ElementId::from("fleet-open"), id.clone()))
                    .ghost()
                    .rounded(px(10.))
                    .h(px(Metrics::ROW_PITCH + 6.))
                    .px_3()
                    .flex_1()
                    .min_w_0()
                    .accessibility_label(format!(
                        "Open {name}, {metadata}, {status} {}",
                        players.as_deref().unwrap_or_default()
                    ))
                    .when(name.chars().count() > 25, |el| el.tooltip(name.to_owned()))
                    .child(
                        row()
                            .w_full()
                            .min_w_0()
                            .gap_3()
                            .child(design::server_icon(record, Metrics::ICON_SIZE, cx))
                            .child(
                                column()
                                    .min_w_0()
                                    .flex_1()
                                    .gap(px(2.))
                                    .child(
                                        typography(TypeRole::RowTitle)
                                            .text_color(p.text)
                                            .truncate()
                                            .child(name.to_owned()),
                                    )
                                    .child(
                                        typography(TypeRole::Subhead)
                                            .text_color(p.muted)
                                            .truncate()
                                            .child(metadata),
                                    ),
                            )
                            .child(
                                row()
                                    .justify_center()
                                    .w(px(100.))
                                    .flex_shrink_0()
                                    .child(status_pill(status, cx)),
                            )
                            .child(
                                row().justify_center().w(px(134.)).flex_shrink_0().child(
                                    typography(TypeRole::Subhead)
                                        .text_color(p.muted)
                                        .max_w_full()
                                        .truncate()
                                        .child(players.unwrap_or_else(|| "—".into())),
                                ),
                            ),
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(FleetEvent::Server(open_id.to_string(), ServerAction::Open))
                    })),
            )
            .child(div().w(px(86.)).flex_shrink_0().when(
                online || design::can_start(status),
                |controls| {
                    let action = if online {
                        ServerAction::Stop
                    } else {
                        ServerAction::Start
                    };
                    controls.child(
                        design::power_button(
                            (ElementId::from("fleet-power"), id.clone()),
                            name,
                            online,
                            cx,
                        )
                        .on_click(cx.listener(move |_, _, _, cx| {
                            cx.emit(FleetEvent::Server(process_id.to_string(), action))
                        })),
                    )
                },
            ))
            .child(
                capsule((ElementId::from("fleet-actions"), id.clone()))
                    .ghost()
                    .w(px(Metrics::CONTROL_HEIGHT))
                    .px_0()
                    .icon(Icon::empty().path("icons/ellipsis.svg"))
                    .accessibility_label(format!("Manage {name}"))
                    .tooltip("Manage server")
                    .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, cx| {
                        let opening_folder = view
                            .upgrade()
                            .is_some_and(|view| view.read(cx).opening_folder);
                        server_actions(menu, &view, &id, &actions_name, opening_folder)
                    }),
            )
    }

    fn sort_control(&self, p: Palette, cx: &Context<Self>) -> impl IntoElement {
        let view = cx.weak_entity();
        let current = self.sort;
        capsule("fleet-sort")
            .ghost()
            .label(format!("Sort: {}", current.label()))
            .text_color(p.muted)
            .dropdown_caret(true)
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
                Sort::ALL.into_iter().fold(menu, |menu, sort| {
                    let view = view.clone();
                    menu.item(
                        PopupMenuItem::new(sort.label())
                            .checked(sort == current)
                            .on_click(move |_, _, cx| {
                                let _ = view.update(cx, |this, cx| {
                                    this.sort = sort;
                                    this.show_page(0, cx);
                                });
                            }),
                    )
                })
            })
    }
}

fn server_actions(
    mut menu: PopupMenu,
    view: &WeakEntity<Fleet>,
    id: &SharedString,
    name: &SharedString,
    opening_folder: bool,
) -> PopupMenu {
    let folder_view = view.clone();
    let folder_id = id.clone();
    menu = menu.item(
        PopupMenuItem::new(if opening_folder {
            "Opening folder…"
        } else {
            "Open folder"
        })
        .disabled(opening_folder)
        .on_click(move |_, window, cx| {
            let _ = folder_view.update(cx, |_, cx| {
                let id = folder_id.clone();
                cx.defer_in(window, move |this, window, cx| {
                    this.open_folder(id.as_ref(), window, cx)
                });
            });
        }),
    );
    for (label, delete) in [("Rename…", false), ("Delete…", true)] {
        let view = view.clone();
        let id = id.clone();
        let name = name.clone();
        menu = menu.item(PopupMenuItem::new(label).on_click(move |_, window, cx| {
            let operation = if delete {
                Operation::Delete(id.to_string(), name.to_string())
            } else {
                Operation::Rename(id.to_string(), name.to_string())
            };
            let _ = view.update(cx, |_, cx| {
                cx.defer_in(window, move |this, window, cx| {
                    this.open_editor(operation, window, cx)
                });
            });
        }));
    }
    menu
}

fn skeleton_row(p: Palette) -> Div {
    row()
        .gap_3()
        .h(px(Metrics::ROW_PITCH))
        .child(
            div()
                .size(px(Metrics::ICON_SIZE))
                .rounded_full()
                .bg(p.inset),
        )
        .child(
            column()
                .gap_2()
                .child(div().w_24().h_3().rounded_full().bg(p.inset))
                .child(div().w_16().h_2().rounded_full().bg(p.inset)),
        )
}

impl Render for Fleet {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        let registry = self.registry.read(cx);
        let query = self.search.read(cx).value();
        let query_text = query.trim().to_lowercase();
        let valid = |record: &&Value| {
            query_text.is_empty()
                || ["name", "framework", "version", "status"]
                    .iter()
                    .any(|key| text(record, key).to_lowercase().contains(&query_text))
        };
        let mut ordered = Vec::new();
        let matched = match self.sort {
            Sort::Added if query_text.is_empty() => registry.records.len(),
            Sort::Added => registry.records.iter().filter(valid).count(),
            sort => {
                ordered.extend(registry.records.iter().filter(valid));
                let compare_name = |left: &Value, right: &Value| {
                    text(left, "name")
                        .chars()
                        .flat_map(char::to_lowercase)
                        .cmp(text(right, "name").chars().flat_map(char::to_lowercase))
                };
                ordered.sort_by(|left, right| {
                    if sort == Sort::Status {
                        text(left, "status")
                            .cmp(text(right, "status"))
                            .then_with(|| compare_name(left, right))
                    } else {
                        compare_name(left, right)
                    }
                });
                ordered.len()
            }
        };
        let pages = matched.div_ceil(PAGE_SIZE).max(1);
        if self.page >= pages {
            self.page = pages - 1;
            self.scroll.set_offset(Point::default());
        }
        let mut list = column().gap_3();
        if let Some(problem) = &registry.error {
            list = list.child(
                column()
                    .items_start()
                    .gap_2()
                    .child(
                        typography(TypeRole::Body)
                            .text_color(p.danger)
                            .child(problem.clone()),
                    )
                    .child(
                        capsule("fleet-retry")
                            .label("Retry")
                            .disabled(registry.pending)
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(FleetEvent::Refresh))),
                    ),
            );
        }
        if matched > 0 {
            let start = self.page * PAGE_SIZE;
            let render_row = |(index, record)| {
                div()
                    .when(index > 0, |row| row.border_t_1().border_color(p.border))
                    .child(self.server_row(record, p, cx))
            };
            let panel = column()
                .bg(p.panel)
                .rounded(px(Metrics::CARD_RADIUS))
                .overflow_hidden();
            let servers = if self.sort == Sort::Added {
                panel.children(
                    registry
                        .records
                        .iter()
                        .filter(valid)
                        .skip(start)
                        .take(PAGE_SIZE)
                        .enumerate()
                        .map(render_row),
                )
            } else {
                panel.children(
                    ordered
                        .into_iter()
                        .skip(start)
                        .take(PAGE_SIZE)
                        .enumerate()
                        .map(render_row),
                )
            };
            list = list.child(servers);
        } else if registry.error.is_none() {
            let empty = registry.records.is_empty();
            let mut placeholder = column().items_center().gap_3().py(px(48.));
            if registry.loading {
                placeholder = placeholder.child(skeleton_row(p));
            }
            placeholder = placeholder.child(typography(TypeRole::Label).text_color(p.text).child(
                if registry.loading {
                    "Loading servers"
                } else if empty {
                    "No servers yet"
                } else {
                    "No matching servers"
                },
            ));
            if !registry.loading {
                placeholder = if empty {
                    placeholder.child(
                        typography(TypeRole::Subhead)
                            .text_color(p.muted)
                            .child("Create a server or import a Catalyst ZIP."),
                    )
                } else {
                    placeholder.child(
                        capsule("fleet-clear-search")
                            .label("Clear search")
                            .on_click(cx.listener(|this, _, w, cx| {
                                this.search.update(cx, |state, cx| state.clean(w, cx));
                            })),
                    )
                };
            }
            list = list.child(placeholder);
        }
        column()
            .size_full()
            .min_h_0()
            .gap(px(if w.viewport_size().height < px(665.) {
                12.
            } else {
                18.
            }))
            .child(
                row()
                    .gap(px(Metrics::GRID_GUTTER))
                    .justify_between()
                    .flex_wrap()
                    .child(
                        row()
                            .gap_2()
                            .child(typography(TypeRole::PageTitle).child("Servers"))
                            .when(!registry.loading, |el| {
                                el.child(
                                    typography(TypeRole::RowTitle)
                                        .text_color(p.muted)
                                        .px_2()
                                        .py(px(2.))
                                        .bg(p.panel)
                                        .rounded_full()
                                        .child(matched.to_string()),
                                )
                            }),
                    )
                    .child(
                        row()
                            .gap_2()
                            .flex_wrap()
                            .child(
                                design::import_button("fleet-import")
                                    .loading(self.picking_archive)
                                    .on_click(
                                        cx.listener(|this, _, w, cx| this.begin_import(w, cx)),
                                    ),
                            )
                            .child(
                                design::create_button("fleet-create")
                                    .disabled(self.picking_archive)
                                    .on_click(
                                        cx.listener(|this, _, w, cx| this.begin_create(w, cx)),
                                    ),
                            ),
                    ),
            )
            .children(self.feedback.as_ref().map(|problem| {
                typography(TypeRole::Subhead)
                    .text_color(p.danger)
                    .child(problem.clone())
            }))
            .child(
                row()
                    .gap_2()
                    .justify_between()
                    .flex_wrap()
                    .child(
                        search_field(
                            &self.search,
                            "Search servers by name, software, version or status",
                            p,
                        )
                        .w_full()
                        .max_w(px(330.)),
                    )
                    .child(self.sort_control(p, cx)),
            )
            .child(design::faded(
                scroll("fleet-records").child(list),
                &self.scroll,
                cx,
            ))
            .when(pages > 1, |el| {
                el.child(
                    row()
                        .justify_end()
                        .gap_2()
                        .child(
                            capsule("fleet-previous")
                                .ghost()
                                .label("Previous")
                                .disabled(self.page == 0)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.show_page(this.page.saturating_sub(1), cx);
                                })),
                        )
                        .child(
                            typography(TypeRole::Subhead)
                                .text_color(p.muted)
                                .child(format!("Page {} of {pages}", self.page + 1)),
                        )
                        .child(
                            capsule("fleet-next")
                                .ghost()
                                .label("Next")
                                .disabled(self.page + 1 == pages)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.show_page(this.page + 1, cx);
                                })),
                        ),
                )
            })
    }
}
