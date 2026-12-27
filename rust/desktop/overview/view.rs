use super::*;
use design::{Metrics, TypeRole, capsule, typography};
use gpui_kit::component::IconName;

impl Overview {
    /// Folder and export are secondary, so they sit as quiet icon buttons next to the
    /// one action that matters: starting or stopping the server.
    pub fn actions(&self, cx: &mut Context<Self>) -> Div {
        let p = Palette::of(cx);
        let status = text(&self.record, "status");
        let active = matches!(status, "Online" | "Starting");
        let icon = |id: &'static str, path: &'static str, label: &'static str| {
            Button::new(id)
                .ghost()
                .rounded_full()
                .size(px(Metrics::CONTROL_HEIGHT))
                .child(svg().path(path).size(px(18.)).text_color(p.muted))
                .accessibility_label(label)
                .tooltip(label)
        };
        row()
            .justify_end()
            .gap_2()
            .child(
                icon("folder", "icons/folder-open.svg", "Open folder").on_click(cx.listener(
                    |this, _, w, cx| this.mutate("openServerFolder", json!([this.id]), w, cx),
                )),
            )
            .child(
                icon("export", "icons/download.svg", "Export as ZIP")
                    .disabled(self.working || matches!(status, "Online" | "Starting" | "Stopping"))
                    .tooltip(if matches!(status, "Online" | "Starting" | "Stopping") {
                        "Stop the server before exporting."
                    } else {
                        "Export as ZIP"
                    })
                    .on_click(cx.listener(|this, _, w, cx| this.export(w, cx))),
            )
            .when(status == "Online", |ui| {
                ui.child(
                    capsule("restart")
                        .label("Restart")
                        .disabled(self.working)
                        .on_click(cx.listener(|this, _, w, cx| {
                            this.mutate("restartServer", json!([this.id]), w, cx)
                        })),
                )
            })
            .when(active, |ui| {
                ui.child(
                    capsule("server-process")
                        .danger()
                        .label("Stop")
                        .disabled(self.working)
                        .on_click(cx.listener(|this, _, w, cx| {
                            this.mutate("stopServer", json!([this.id]), w, cx)
                        })),
                )
            })
            .when(!active, |ui| {
                ui.child(
                    capsule("server-process")
                        .primary()
                        .label(if matches!(status, "Starting" | "Stopping") {
                            status
                        } else {
                            "Start"
                        })
                        .disabled(self.working || matches!(status, "Starting" | "Stopping"))
                        .on_click(cx.listener(|this, _, w, cx| this.start(w, cx))),
                )
            })
    }

    /// One address to share: the public tunnel when it runs, otherwise the local one.
    pub(super) fn connections(&self, cx: &mut Context<Self>) -> Div {
        let p = Palette::of(cx);
        let online = text(&self.record, "status") == "Online";
        if let Some(alias) = self.record["proxyLink"]["alias"].as_str() {
            return row().child(
                typography(TypeRole::Subhead)
                    .text_color(p.muted)
                    .child(format!("Velocity  ·  /server {alias}")),
            );
        }
        let public = self.tunnel["publicUrl"]
            .as_str()
            .filter(|_| online)
            .map(|url| url.trim_start_matches("tcp://").to_owned());
        let sharing = public.is_some();
        let address = public.or_else(|| {
            if self.record["framework"] == "Velocity" {
                self.props.as_array()?.iter().find(|r| r["key"] == "bind")?["value"]
                    .as_str()
                    .map(str::to_owned)
            } else {
                self.ip.as_ref().map(|ip| format!("{ip}:{}", self.port()))
            }
        });
        let mut bar = row().gap_2().min_w_0();
        if let Some(address) = address {
            let hidden = design::addresses_hidden(cx) && !self.reveal;
            bar = bar.child(address_chip(address, hidden, online && !sharing, p));
            if design::addresses_hidden(cx) {
                bar = bar.child(
                    Button::new("reveal-address")
                        .ghost()
                        .rounded_full()
                        .icon(if self.reveal {
                            IconName::EyeOff
                        } else {
                            IconName::Eye
                        })
                        .tooltip(if self.reveal {
                            "Hide address"
                        } else {
                            "Show address"
                        })
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.reveal = !this.reveal;
                            cx.notify();
                        })),
                );
            }
        }
        if sharing {
            bar = bar.child(
                capsule("stop-sharing")
                    .ghost()
                    .label("Stop sharing")
                    .disabled(self.working)
                    .on_click(cx.listener(|this, _, w, cx| {
                        this.mutate("stopNgrok", json!([this.id]), w, cx)
                    })),
            );
        } else if online && self.tunnel["installed"] == true {
            bar = bar.child(
                capsule("share")
                    .ghost()
                    .label("Share online")
                    .disabled(self.working)
                    .on_click(cx.listener(|this, _, w, cx| {
                        this.mutate("startNgrok", json!([this.id, this.port()]), w, cx)
                    })),
            );
        }
        bar
    }
}

fn ram(mb: u64) -> String {
    if mb < 1024 {
        format!("{mb} MB")
    } else if mb.is_multiple_of(1024) {
        format!("{} GB", mb / 1024)
    } else {
        format!("{:.1} GB", mb as f64 / 1024.)
    }
}

impl Render for Overview {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        let online = text(&self.record, "status") == "Online";
        let proxy = self.record["framework"] == "Velocity";
        let live = |key: &str| self.stats[key].as_u64().filter(|_| online);
        let players = match (online && self.stats["playersKnown"] != false, proxy) {
            (false, _) => "—".into(),
            (true, true) => live("playerCount").map_or("—".into(), |n| n.to_string()),
            (true, false) => text(&self.record, "players").replace(' ', ""),
        };
        let resident = live("processMemoryMB");
        let used = resident.or_else(|| live("memoryUsedMB"));
        let limit = live("memoryMaxMB").or_else(|| self.record["ramMB"].as_u64());
        let source = if resident.is_some() {
            "Process RAM"
        } else if used.is_some() {
            "JVM heap"
        } else {
            "Memory"
        };
        let limit = limit.map_or_else(
            || source.into(),
            |mb| format!("{} · {} heap limit", source, ram(mb)),
        );
        let tick = self.stats["tps"].as_f64().filter(|_| online);
        let stats = [
            (
                "Players now",
                players,
                if !online {
                    "Server offline"
                } else if proxy && self.stats["playersKnown"] != true {
                    "Waiting for player count"
                } else if proxy {
                    "Connected to proxy"
                } else {
                    "Live player count"
                }
                .to_owned(),
                Hsla::from(rgb(0x5782ee)),
            ),
            (
                "Memory usage",
                used.map_or("—".into(), ram),
                limit,
                Hsla::from(rgb(0x9871dc)),
            ),
            if proxy {
                (
                    "Proxy port",
                    self.port().to_string(),
                    text(&self.record, "status").to_owned(),
                    p.positive,
                )
            } else {
                (
                    "Tick rate",
                    tick.map_or("—".into(), |tps| format!("{tps:.1} TPS")),
                    if tick.is_some() && self.stats["tpsEstimated"] == true {
                        "Estimated from tick time"
                    } else if online && tick.is_none() {
                        "Waiting for tick data"
                    } else {
                        "20.0 TPS is ideal"
                    }
                    .to_owned(),
                    p.positive,
                )
            },
            (
                "Storage",
                self.disk.map_or("—".into(), design::size),
                "Server files on disk".into(),
                p.muted,
            ),
        ];
        let compact = window.viewport_size().height < px(640.);
        let tiles =
            row()
                .gap_3()
                .flex_shrink_0()
                .children(stats.into_iter().enumerate().map(
                    |(i, (title, value, detail, color))| {
                        column()
                            .flex_1()
                            .min_w_0()
                            .gap_1()
                            .px_4()
                            .py_3()
                            .rounded(px(Metrics::CARD_RADIUS))
                            .bg(p.panel)
                            .child(
                                typography(TypeRole::Footnote)
                                    .text_color(p.muted)
                                    .child(title),
                            )
                            .child(
                                row()
                                    .justify_between()
                                    .gap_1()
                                    .child(typography(TypeRole::Headline).truncate().child(value))
                                    .children(self.history.chart(i, color)),
                            )
                            .child(
                                typography(TypeRole::Footnote)
                                    .text_color(p.muted)
                                    .truncate()
                                    .child(detail),
                            )
                    },
                ));
        let console = column()
            .flex_1()
            .min_h(px(if compact { 112. } else { 162. }))
            .rounded(px(Metrics::CARD_RADIUS))
            .bg(p.panel)
            .overflow_hidden()
            .child(
                TypeRole::Footnote
                    .style(design::scroll("console-lines").track_scroll(&self.scroll))
                    .px_5()
                    .py_4()
                    .gap(px(2.))
                    .font_family("Google Sans Code")
                    .when(self.logs.is_empty(), |ui| {
                        ui.text_color(p.muted).child(if online {
                            "Waiting for output…"
                        } else {
                            "Start the server to see its console."
                        })
                    })
                    .children(self.logs.iter().enumerate().map(|(index, line)| {
                        let color = match line.kind {
                            console::Kind::Error => p.danger,
                            console::Kind::System => p.muted,
                            console::Kind::Output => p.text,
                        };
                        // One selectable run per line, time included, so copied text
                        // reads like the log file. Lines never shrink: the scroll column
                        // would squeeze a wrapped line to its minimum height and the next
                        // line would paint over it.
                        div()
                            .w_full()
                            .flex_shrink_0()
                            .min_h(px(21.))
                            .text_color(color)
                            .child(
                                // Each line is its own run; the window's selection joins
                                // them in reading order when a drag crosses lines.
                                gpui_kit::base::SelectableText::new(
                                    ("console-line", index),
                                    line.text.clone(),
                                )
                                .document_order(index as u64)
                                .highlights(line.highlights(p.tertiary)),
                            )
                    })),
            )
            .child(
                div()
                    .p_2()
                    .border_t_1()
                    .border_color(p.border)
                    .capture_key_down(cx.listener(|this, event: &KeyDownEvent, w, cx| {
                        let keys = &event.keystroke;
                        if keys.modifiers.modified() {
                            return;
                        }
                        match keys.key.as_str() {
                            "up" => this.recall(true, w, cx),
                            "down" => this.recall(false, w, cx),
                            _ => return,
                        }
                        cx.stop_propagation();
                    }))
                    .child(
                        Input::new(&self.input)
                            .h(px(Metrics::CONTROL_HEIGHT))
                            .aria_label("Minecraft command")
                            .appearance(false)
                            .prefix(
                                typography(TypeRole::RowTitle)
                                    .text_color(p.tertiary)
                                    .child("›"),
                            )
                            .disabled(!online),
                    ),
            );
        column()
            .size_full()
            .min_h_0()
            .gap(px(if compact { 10. } else { Metrics::GRID_GUTTER }))
            .pb(px(if compact { 4. } else { 12. }))
            .child(
                row()
                    .justify_between()
                    .gap_3()
                    .flex_shrink_0()
                    .child(self.connections(cx))
                    .child(self.actions(cx)),
            )
            .child(tiles)
            .child(console)
            .when_some(
                self.message.as_ref().filter(|(err, _)| *err),
                |ui, (_, msg)| {
                    ui.child(
                        typography(TypeRole::Subhead)
                            .text_color(p.danger)
                            .child(msg.clone()),
                    )
                },
            )
    }
}

/// The server address as a quiet chip; clicking copies it.
/// The join address as a copy button; copying always gives the real address, even
/// while it is masked on screen.
fn address_chip(address: String, hidden: bool, configured: bool, p: Palette) -> Button {
    let shown = if hidden {
        design::mask_address(&address)
    } else {
        address.clone()
    };
    let shown = if configured {
        format!("Configured: {shown}")
    } else {
        shown
    };
    Button::new("copy-address")
        .ghost()
        .rounded_full()
        .h(px(Metrics::CONTROL_HEIGHT))
        .px_4()
        .bg(p.panel)
        .min_w_0()
        .accessibility_label("Copy address")
        .tooltip(if configured {
            "Copy configured address. Port changes take effect after restart."
        } else {
            "Copy address"
        })
        .child(
            row()
                .gap_2()
                .child(
                    svg()
                        .path("icons/copy.svg")
                        .size(px(15.))
                        .text_color(p.muted),
                )
                .min_w_0()
                .child(
                    typography(TypeRole::RowTitle)
                        .min_w_0()
                        .truncate()
                        .child(shown),
                ),
        )
        .on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(address.clone())))
}
