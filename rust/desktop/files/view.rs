mod editor;

use gpui_kit::{
    component::{
        Disableable, Icon, IconName, Sizable, WindowExt,
        button::{Button, ButtonCustomVariant, ButtonVariants},
        input::Editor,
        menu::{ContextMenuExt, DropdownMenu, PopupMenu, PopupMenuItem},
    },
    prelude::FluentBuilder as _,
    *,
};

use super::{
    EDIT_LIMIT, Entry, Files, OpenFile, Sort,
    dialogs::{Intent, Mutation},
    parent,
};
use crate::desktop::{
    admin::search_input,
    design::{
        Metrics, Palette, TypeRole, capsule, column, error, row, size, timestamp, typography,
    },
};

/// Height of one file row; denser than settings rows so more of a folder fits.
const ROW: f32 = 48.;

impl Render for Files {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.load_root || self.close_dialog.is_some() {
            cx.defer_in(window, |this, window, cx| {
                if let Some(id) = this.close_dialog.take() {
                    window.close_dialog_by_id(id, cx);
                }
                if std::mem::take(&mut this.load_root) {
                    this.clear_search(window, cx);
                    this.list(String::new(), window, cx);
                }
            });
        }
        // Keep the editor in sight when a file opens, including at the minimum
        // window size and when the assistant takes part of the window.
        row()
            .size_full()
            .min_h_0()
            .items_stretch()
            .gap(px(Metrics::GRID_GUTTER))
            .child(
                self.render_explorer(cx)
                    .w(relative(0.39))
                    .min_w(px(280.))
                    .max_w(px(376.))
                    .flex_shrink_0(),
            )
            .child(self.render_editor(cx).flex_1().min_w_0())
    }
}

impl Files {
    fn render_explorer(&self, cx: &mut Context<Self>) -> Div {
        let p = Palette::of(cx);
        let busy = self.listing || self.load_root;
        let ready = self.browse_ready();
        let up = Button::new("files-up")
            .ghost()
            .rounded_full()
            .size(px(32.))
            .icon(Icon::empty().path("icons/arrow-up.svg"))
            .accessibility_label("Up one folder")
            .tooltip("Up one folder")
            .disabled(!ready || self.dir.is_empty())
            .on_click(cx.listener(|this, _, window, cx| {
                if this.browse_ready() && !this.dir.is_empty() {
                    this.list(parent(&this.dir).to_owned(), window, cx);
                }
            }));
        let refresh = Button::new("files-refresh")
            .ghost()
            .rounded_full()
            .size(px(26.))
            .icon(
                Icon::new(IconName::RefreshCw)
                    .size_3p5()
                    .text_color(p.tertiary),
            )
            .accessibility_label("Refresh")
            .tooltip(if self.list_error.is_some() {
                "Retry"
            } else {
                "Refresh"
            })
            .disabled(!ready)
            .on_click(cx.listener(|this, _, window, cx| {
                if this.browse_ready() {
                    let path = this.list_error.as_ref().map_or(&this.dir, |(path, _)| path);
                    this.list(path.clone(), window, cx);
                }
            }));
        let folder = if self.dir.is_empty() {
            row()
                .gap_2()
                .pl_2()
                .flex_1()
                .child(Icon::new(IconName::Folder).size_4().text_color(p.muted))
                .child(typography(TypeRole::RowTitle).child("Server files"))
        } else {
            let view = cx.weak_entity();
            let dir = self.dir.clone();
            let current = dir.rsplit('/').next().unwrap_or_default().to_owned();
            row().min_w_0().flex_1().child(up).child(
                Button::new("files-path")
                    .ghost()
                    .rounded_full()
                    .flex_shrink_1()
                    .min_w_0()
                    .px_2()
                    .disabled(!ready)
                    .accessibility_label(format!("Choose a parent folder of {dir}"))
                    .tooltip(dir.clone())
                    .child(
                        typography(TypeRole::RowTitle)
                            .min_w_0()
                            .truncate()
                            .child(current),
                    )
                    .dropdown_caret(true)
                    .dropdown_menu_with_anchor(Anchor::TopLeft, move |mut menu, _, _| {
                        menu = menu.scrollable(true).max_w(px(340.));
                        let mut ancestor = parent(&dir);
                        loop {
                            let path = ancestor.to_owned();
                            let view = view.clone();
                            let label = if ancestor.is_empty() {
                                "Server files"
                            } else {
                                ancestor
                            };
                            menu = menu.item(PopupMenuItem::new(label.to_owned()).on_click(
                                move |_, window, cx| {
                                    let _ = view.update(cx, |this, cx| {
                                        if this.browse_ready() {
                                            this.list(path.clone(), window, cx);
                                        }
                                    });
                                },
                            ));
                            if ancestor.is_empty() {
                                break;
                            }
                            ancestor = parent(ancestor);
                        }
                        menu
                    }),
            )
        };
        let search = search_input(&self.search, cx)
            .aria_label("Search this folder")
            .h(px(36.))
            .px_3();
        let table = column().min_h_0().flex_1();
        let table = if self.visible.is_empty() {
            let message = if busy || self.list_error.is_some() {
                None
            } else if !self.query.is_empty() {
                Some(format!(
                    "No items match “{}”.",
                    self.search.read(cx).value().trim()
                ))
            } else if self.dir.is_empty() {
                Some("No files yet. Start the server once to create them.".into())
            } else {
                Some("This folder is empty.".into())
            };
            table.children(message.map(|message| {
                typography(TypeRole::Subhead)
                    .py_4()
                    .text_color(p.muted)
                    .child(message)
            }))
        } else {
            let view = cx.weak_entity();
            let list = uniform_list("files-list", self.visible.len(), move |range, _, cx| {
                let Some(view) = view.upgrade() else {
                    return Vec::new();
                };
                let this = view.read(cx);
                let p = Palette::of(cx);
                range
                    .filter_map(|index| this.visible.get(index))
                    .map(|&index| this.entry_row(&this.entries[index], view.downgrade(), p, cx))
                    .collect()
            })
            .track_scroll(&self.scroll)
            .w_full()
            .min_h_0();
            table.child(list.flex_1())
        };
        column()
            .gap_2()
            .min_w_0()
            .min_h_0()
            .child(
                row()
                    .gap_1()
                    .h(px(40.))
                    .flex_shrink_0()
                    .child(folder)
                    .child(refresh),
            )
            .child(
                row()
                    .gap_1()
                    .flex_shrink_0()
                    .child(div().min_w_0().flex_1().child(search))
                    .child(self.sort_control(cx)),
            )
            .when(busy, |el| {
                el.child(
                    typography(TypeRole::Subhead)
                        .text_color(p.muted)
                        .child("Loading…"),
                )
            })
            .children(
                self.list_error
                    .as_ref()
                    .map(|(_, message)| error(message.clone(), cx)),
            )
            .child(table)
    }

    fn sort_control(&self, cx: &Context<Self>) -> impl IntoElement {
        let view = cx.weak_entity();
        let current = self.sort;
        let descending = self.descending;
        let label = match current {
            Sort::Name => "Name",
            Sort::Size => "Size",
            Sort::Modified => "Modified",
        };
        let direction = if descending {
            "descending"
        } else {
            "ascending"
        };
        Button::new("files-sort")
            .ghost()
            .small()
            .rounded_full()
            .px_2()
            .icon(Icon::empty().path(if descending {
                "icons/arrow-down.svg"
            } else {
                "icons/arrow-up.svg"
            }))
            .label(label)
            .dropdown_caret(true)
            .accessibility_label(format!("Sort by {label}, {direction}"))
            .tooltip("Sort files")
            .dropdown_menu_with_anchor(Anchor::TopRight, move |mut menu, _, _| {
                for (value, label) in [
                    (Sort::Name, "Name"),
                    (Sort::Size, "Size"),
                    (Sort::Modified, "Last modified"),
                ] {
                    let view = view.clone();
                    menu = menu.item(
                        PopupMenuItem::new(label)
                            .checked(value == current)
                            .on_click(move |_, _, cx| {
                                let _ = view.update(cx, |this, cx| {
                                    this.sort = value;
                                    this.sort_entries(true);
                                    cx.notify();
                                });
                            }),
                    );
                }
                menu = menu.separator();
                for (value, label) in [(false, "Ascending"), (true, "Descending")] {
                    let view = view.clone();
                    menu = menu.item(
                        PopupMenuItem::new(label)
                            .checked(value == descending)
                            .on_click(move |_, _, cx| {
                                let _ = view.update(cx, |this, cx| {
                                    this.descending = value;
                                    this.sort_entries(true);
                                    cx.notify();
                                });
                            }),
                    );
                }
                menu
            })
    }

    fn entry_row(&self, entry: &Entry, view: WeakEntity<Self>, p: Palette, cx: &App) -> AnyElement {
        let ready = self.browse_ready();
        let selected = self.editor.as_ref().is_some_and(|editor| {
            parent(&editor.path) == self.dir
                && editor.path.rsplit('/').next() == Some(entry.name.as_ref())
        });
        let name = entry.name.clone();
        let directory = entry.is_directory;
        let bytes = entry.size;
        let open = view.clone();
        let name_click = name.clone();
        let line = row()
            .id((ElementId::from("file-entry"), name.clone()))
            .w_full()
            .h(px(ROW))
            .gap_2()
            .px_1()
            .rounded(px(10.))
            .hover(|el| el.bg(p.hover))
            .when(selected, |el| el.bg(p.selected))
            .child(
                Button::new("open-file")
                    // The row paints hover and selection, so the button stays clear.
                    .custom(
                        ButtonCustomVariant::new(cx)
                            .color(p.panel.opacity(0.))
                            .hover(p.panel.opacity(0.))
                            .active(p.panel.opacity(0.))
                            .foreground(p.text),
                    )
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .px_0()
                    .disabled(!ready)
                    .tooltip(name.clone())
                    .accessibility_label(name.clone())
                    .child(
                        row()
                            .w_full()
                            .min_w_0()
                            .gap(px(Metrics::TITLE_GAP))
                            .child(
                                row()
                                    .size(px(32.))
                                    .rounded(px(8.))
                                    .bg(if directory {
                                        p.accent.opacity(0.14)
                                    } else {
                                        p.panel
                                    })
                                    .justify_center()
                                    .flex_shrink_0()
                                    .child(
                                        Icon::new(if directory {
                                            IconName::Folder
                                        } else {
                                            IconName::File
                                        })
                                        .size_4()
                                        .text_color(if directory { p.accent } else { p.muted }),
                                    ),
                            )
                            .child(
                                column()
                                    .flex_1()
                                    .min_w_0()
                                    .child(
                                        typography(TypeRole::RowTitle)
                                            .truncate()
                                            .child(name.clone()),
                                    )
                                    .child(
                                        typography(TypeRole::Footnote)
                                            .truncate()
                                            .text_color(p.muted)
                                            .child(format!(
                                                "{} · {}",
                                                entry_size(entry),
                                                timestamp(&entry.modified_at, "%Y-%m-%d %H:%M")
                                            )),
                                    ),
                            ),
                    )
                    .on_click(move |_, window, cx| {
                        let _ = open.update(cx, |this, cx| {
                            this.open(&name_click, directory, bytes, window, cx)
                        });
                    }),
            );
        let actions = Button::new("file-actions")
            .ghost()
            .rounded_full()
            .size(px(32.))
            .icon(IconName::Ellipsis)
            .accessibility_label(format!("Actions for {name}"))
            .tooltip("File actions")
            .disabled(!ready)
            .flex_shrink_0();
        if ready {
            let dropdown_view = view.clone();
            let dropdown_name = name.clone();
            line.child(
                actions.dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
                    file_menu(menu, &dropdown_view, &dropdown_name, directory, bytes)
                }),
            )
            .context_menu(move |menu, _, _| file_menu(menu, &view, &name, directory, bytes))
            .into_any_element()
        } else {
            line.child(actions).into_any_element()
        }
    }
}

fn file_menu(
    mut menu: PopupMenu,
    view: &WeakEntity<Files>,
    name: &SharedString,
    directory: bool,
    bytes: u64,
) -> PopupMenu {
    let open = view.clone();
    let open_name = name.clone();
    menu = menu.item(PopupMenuItem::new("Open").on_click(move |_, window, cx| {
        let name = open_name.clone();
        let _ = open.update(cx, |_, cx| {
            cx.defer_in(window, move |this, window, cx| {
                this.open(&name, directory, bytes, window, cx);
            })
        });
    }));
    for kind in Mutation::ALL {
        let name = name.clone();
        let view = view.clone();
        menu = menu.item(
            PopupMenuItem::new(kind.label()).on_click(move |_, window, cx| {
                let name = name.clone();
                let _ = view.update(cx, |_, cx| {
                    cx.defer_in(window, move |this, window, cx| {
                        if this.browse_ready() {
                            this.open_dialog(
                                Intent::Mutate {
                                    kind,
                                    name,
                                    folder: directory,
                                },
                                window,
                                cx,
                            );
                        }
                    })
                });
            }),
        );
    }
    menu
}

fn entry_size(entry: &Entry) -> String {
    if entry.is_directory {
        "Folder".into()
    } else {
        size(entry.size)
    }
}
