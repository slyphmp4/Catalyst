use super::*;
use crate::desktop::design::action_enabled;

impl Properties {
    pub(super) fn property_search(&self, cx: &Context<Self>) -> Div {
        row()
            .flex_1()
            .min_w_0()
            .gap_2()
            .justify_end()
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .max_w(px(310.))
                    .child(search_input(&self.search, cx).aria_label("Search properties")),
            )
            .child(
                Button::new("refresh-properties")
                    .ghost()
                    .rounded_full()
                    .icon(IconName::RefreshCw)
                    .accessibility_label("Reload properties from disk")
                    .tooltip(if self.load_failed {
                        "Retry"
                    } else {
                        "Reload from disk"
                    })
                    .disabled(self.loading || self.saving || self.refresh_pending)
                    .on_click(cx.listener(|this, _, w, cx| this.load_properties(w, cx))),
            )
    }

    pub(super) fn property_actions(&self, cx: &Context<Self>) -> Div {
        let p = Palette::of(cx);
        let busy = self.loading || self.saving || self.refresh_pending;
        row()
            .gap_3()
            .flex_shrink_0()
            .py_2()
            .pl_4()
            .pr_2()
            .rounded(px(14.))
            .bg(p.panel)
            .child(
                typography(TypeRole::Subhead)
                    .flex_1()
                    .child(if self.conflicts {
                        "This file also changed on disk. Saving will keep your edits."
                    } else if self.load_failed {
                        "Reload the file before saving your changes."
                    } else {
                        "Unsaved changes"
                    }),
            )
            .child(
                Button::new("discard-properties")
                    .ghost()
                    .rounded_full()
                    .label("Discard")
                    .disabled(busy)
                    .on_click(cx.listener(|this, _, w, cx| this.discard_properties(w, cx))),
            )
            .child(
                action_enabled(
                    capsule("save-properties").primary().label(if self.saving {
                        "Saving…"
                    } else {
                        "Save changes"
                    }),
                    !busy && !self.load_failed,
                    p,
                )
                .on_click(cx.listener(|this, _, w, cx| this.save_properties(w, cx))),
            )
    }

    pub(super) fn property_panel(&self, cx: &mut Context<Self>) -> Div {
        let busy = self.loading || self.saving || self.refresh_pending;
        let query = self.search.read(cx).value().trim().to_ascii_lowercase();
        let mut body = column()
            .gap(px(Metrics::GRID_GUTTER))
            .pb(px(Metrics::PAGE_INSET))
            .when(self.loading && self.rows.is_none(), |el| {
                el.child(muted("Loading…", cx))
            });
        let Some(rows) = &self.rows else {
            return body;
        };
        if rows.iter().all(|prop| prop.line.comment.is_some()) {
            return body.child(
                column()
                    .items_center()
                    .gap_1()
                    .py(px(48.))
                    .child(typography(TypeRole::Label).child("No properties yet"))
                    .child(muted(
                        "Start the server once to create server.properties.",
                        cx,
                    )),
            );
        }
        let mut visible = false;
        for category in Category::ALL {
            let matching = rows
                .iter()
                .enumerate()
                .filter(|(_, prop)| {
                    prop.line.comment.is_none()
                        && Category::of(&prop.line.key) == category
                        && (query.is_empty()
                            || prop.line.key.to_ascii_lowercase().contains(&query)
                            || humanize(&prop.line.key)
                                .to_ascii_lowercase()
                                .contains(&query)
                            || (!secret_key(&prop.line.key)
                                && prop.value(cx).to_ascii_lowercase().contains(&query)))
                })
                .map(|(index, _)| index)
                .collect::<Vec<_>>()
                .into_iter()
                .map(|index| self.property_row(index, &rows[index], busy, cx))
                .collect::<Vec<_>>();
            if matching.is_empty() {
                continue;
            }
            visible = true;
            body = body.child(group(category.label(), matching, cx));
        }
        if !visible {
            body = body.child(muted(format!("Nothing matches “{query}”."), cx));
        }
        body
    }

    /// Common settings get a short explanation. The raw key remains searchable
    /// and is shown alongside edits so changes can be compared with the file.
    fn property_row(
        &self,
        index: usize,
        prop: &Property,
        busy: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let p = Palette::of(cx);
        let key = prop.line.key.clone();
        let label = humanize(&key);
        let control = if let Some(input) = &prop.input {
            div()
                .w(px(220.))
                .child(
                    naked_input(input, cx)
                        .aria_label(label.clone())
                        .disabled(busy),
                )
                .into_any_element()
        } else if matches!(prop.line.value.as_str(), "true" | "false") {
            crate::desktop::toggle::Toggle::new(("property-toggle", index))
                .accessibility_label(label.clone())
                .checked(prop.line.value == "true")
                .disabled(busy)
                .on_change(cx.listener(move |this, checked: &bool, _, cx| {
                    this.set_value(index, if *checked { "true" } else { "false" }, cx)
                }))
                .into_any_element()
        } else {
            row()
                .gap(px(2.))
                .p(px(3.))
                .rounded_full()
                .bg(p.background)
                .children(
                    Kind::choices(&key)
                        .iter()
                        .copied()
                        .enumerate()
                        .map(|(i, choice)| {
                            let active = prop.line.value == choice;
                            Button::new(("property-choice", index * 8 + i))
                                .ghost()
                                .rounded_full()
                                .compact()
                                .h(px(28.))
                                .px_3()
                                .bg(if active {
                                    p.control
                                } else {
                                    p.background.opacity(0.)
                                })
                                .child(
                                    typography(TypeRole::Footnote)
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(if active { p.text } else { p.muted })
                                        .child(capitalize(choice)),
                                )
                                .disabled(busy)
                                .aria_selected(active)
                                .accessibility_label(format!("{label}, {}", capitalize(choice)))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.set_value(index, choice, cx)
                                }))
                        }),
                )
                .into_any_element()
        };
        let edited = prop.edited(cx);
        list_row(
            label,
            Some(SharedString::from(if edited {
                format!("{key} · edited")
            } else {
                property_hint(&key).unwrap_or(&key).to_owned()
            })),
            control,
            cx,
        )
    }

    pub(super) fn set_value(&mut self, index: usize, value: &str, cx: &mut Context<Self>) {
        if self.loading || self.saving || self.refresh_pending {
            return;
        }
        if let Some(prop) = self.rows.as_mut().and_then(|rows| rows.get_mut(index)) {
            prop.line.value = value.to_owned();
            if !self.load_failed {
                self.feedback = Feedback::None;
            }
            cx.notify();
        }
    }
}

/// "max-players" → "Max players", so rows read like settings instead of file keys.
fn humanize(key: &str) -> String {
    match key {
        "gamemode" => "Game mode".into(),
        "force-gamemode" => "Force game mode".into(),
        "pvp" => "Player vs. player (PvP)".into(),
        "motd" => "Message of the day".into(),
        "white-list" => "Whitelist".into(),
        "enforce-whitelist" => "Enforce whitelist".into(),
        "server-ip" => "Server IP".into(),
        "enable-rcon" => "Enable RCON".into(),
        "rcon.password" => "RCON password".into(),
        "rcon.port" => "RCON port".into(),
        "max-players" => "Player limit".into(),
        "enable-command-block" => "Command blocks".into(),
        "online-mode" => "Verify player accounts".into(),
        "level-name" => "World folder".into(),
        "level-seed" => "World seed".into(),
        "resource-pack-sha1" => "Resource pack SHA-1".into(),
        _ => capitalize(&key.replace(['-', '.', '_'], " ")),
    }
}

fn capitalize(value: &str) -> String {
    let mut chars = value.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

fn property_hint(key: &str) -> Option<&'static str> {
    Some(match key {
        "difficulty" => "Affects hostile mobs and survival",
        "gamemode" => "Default mode for new players",
        "max-players" => "Maximum number of players online at once",
        "white-list" => "Only allow players on the whitelist",
        "pvp" => "Allow players to damage each other",
        "spawn-protection" => "Protected radius around spawn in blocks",
        "motd" => "Shown in the Minecraft server list",
        "simulation-distance" => "Activity radius around players in chunks",
        "view-distance" => "World radius sent to players in chunks",
        "server-ip" => "Leave blank to bind to all interfaces",
        "server-port" => "Port players use to connect",
        _ => return None,
    })
}
