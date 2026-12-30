use super::*;
use design::{Metrics, TypeRole, capsule, glyph, ram, typography};
use gpui_kit::component::{Icon, IconName};

impl Overview {
    /// Folder and export are secondary, so they sit as quiet icon buttons next to the
    /// one action that matters: starting or stopping the server.
    pub fn actions(&self, cx: &mut Context<Self>) -> Div {
        let p = Palette::of(cx);
        let status = text(&self.record, "status");
        let active = matches!(status, "Online" | "Starting");
        let idle = design::can_start(status);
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
            .flex_shrink_0()
            .gap_2()
            .child(
                icon("folder", "icons/folder-open.svg", "Open folder")
                    .disabled(self.working)
                    .on_click(cx.listener(|this, _, w, cx| {
                        this.mutate("openServerFolder", json!([this.id]), w, cx)
                    })),
            )
            .child(
                icon("export", "icons/download.svg", "Export as ZIP")
                    .disabled(self.working || !idle)
                    .tooltip(if !idle {
                        "Stop the server before exporting."
                    } else {
                        "Export as ZIP"
                    })
                    .on_click(cx.listener(|this, _, w, cx| this.export(w, cx))),
            )
            .when(status == "Online", |ui| {
                ui.child(
                    capsule("restart")
                        .icon(Icon::empty().path("icons/rotate-cw.svg"))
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
                        .icon(Icon::empty().path("icons/square.svg"))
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
                        .when(idle, |button| {
                            button.icon(Icon::empty().path("icons/play.svg"))
                        })
                        .label(if matches!(status, "Stopping" | "Restarting") {
                            status
                        } else {
                            "Start"
                        })
                        .disabled(self.working || !idle)
                        .on_click(cx.listener(|this, _, w, cx| this.start(w, cx))),
                )
            })
    }

    /// One address to share: the public tunnel when it runs, otherwise the local one.
    pub(super) fn connections(&self, cx: &mut Context<Self>) -> Div {
        let p = Palette::of(cx);
        let online = text(&self.record, "status") == "Online";
        if let Some(alias) = self.record["proxyLink"]["alias"].as_str() {
            return row().min_w_0().child(
                typography(TypeRole::Subhead)
                    .min_w_0()
                    .truncate()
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
        let mut bar = row().gap_2().flex_1().min_w_0();
        if let Some(address) = address {
            let hidden = design::addresses_hidden(cx) && !self.reveal;
            bar = bar.child(
                address_chip(
                    &address,
                    hidden,
                    online && !sharing,
                    self.copied.is_some(),
                    p,
                )
                .on_click(cx.listener(move |this, _, _, cx| this.copy_address(&address, cx))),
            );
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
                        .accessibility_label(if self.reveal {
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
                    .tooltip("Open a public tunnel with ngrok")
                    .disabled(self.working)
                    .on_click(cx.listener(|this, _, w, cx| {
                        this.mutate("startNgrok", json!([this.id, this.port()]), w, cx)
                    })),
            );
        }
        bar
    }
}

impl Render for Overview {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        let online = text(&self.record, "status") == "Online";
        let proxy = self.record["framework"] == "Velocity";
        let live = |key: &str| self.stats[key].as_u64().filter(|_| online);
        let status = text(&self.record, "status");
        let (players, player_hint) = player_metric(&self.record, &self.stats);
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
            || "Heap limit unknown".into(),
            |mb| format!("{} heap limit", ram(mb)),
        );
        let tick = self.stats["tps"].as_f64().filter(|_| online);
        let stats = [
            (
                if proxy { "Connections" } else { "Players" },
                players,
                player_hint,
                Hsla::from(rgb(0x5782ee)),
            ),
            (
                source,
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
                        "Estimated TPS"
                    } else if online && tick.is_none() {
                        "Waiting for data"
                    } else {
                        "Target 20 TPS"
                    }
                    .to_owned(),
                    p.positive,
                )
            },
            (
                "Storage",
                self.disk.map_or("—".into(), design::size),
                "Server files".into(),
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
                            .px(px(if compact { 12. } else { 16. }))
                            .py(px(if compact { 10. } else { 14. }))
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
                                    .gap_3()
                                    .child(
                                        typography(TypeRole::Headline).flex_shrink_0().child(value),
                                    )
                                    .when(online, |row| row.children(self.history.chart(i, color))),
                            )
                            .child(
                                typography(TypeRole::Footnote)
                                    .text_color(p.muted)
                                    .truncate()
                                    .child(detail),
                            )
                    },
                ));
        let has_logs = !self.logs.is_empty();
        let console = column()
            .flex_1()
            .min_h_0()
            .rounded(px(Metrics::CARD_RADIUS))
            .bg(p.panel)
            .overflow_hidden()
            .child(
                row()
                    .flex_shrink_0()
                    .gap_2()
                    .px_4()
                    .h(px(if compact { 34. } else { 42. }))
                    .border_b_1()
                    .border_color(p.border)
                    .child(glyph("icons/terminal.svg", p.muted, 16.))
                    .child(typography(TypeRole::Button).child("Console"))
                    .child(div().flex_1())
                    .when(has_logs, |el| {
                        el.child(
                            Button::new("latest-logs")
                                .ghost()
                                .rounded_full()
                                .h(px(30.))
                                .px_2()
                                .accessibility_label("Jump to latest output")
                                .tooltip("Jump to latest output")
                                .child(
                                    row()
                                        .gap_1()
                                        .child(
                                            typography(TypeRole::Footnote)
                                                .text_color(p.muted)
                                                .child("Latest"),
                                        )
                                        .child(glyph("icons/arrow-down-to-line.svg", p.muted, 15.)),
                                )
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.scroll.scroll_to_bottom();
                                    cx.notify();
                                })),
                        )
                    }),
            )
            .child(
                TypeRole::Footnote
                    .style(design::scroll("console-lines").track_scroll(&self.scroll))
                    .px_4()
                    .py(px(if compact { 8. } else { 12. }))
                    .gap(px(2.))
                    .font_family("Google Sans Code")
                    .when(!has_logs, |ui| {
                        ui.items_center().justify_center().child(
                            typography(TypeRole::Subhead)
                                .text_color(p.muted)
                                .font_family("SN Pro")
                                .child(
                                    if online
                                        || matches!(status, "Starting" | "Stopping" | "Restarting")
                                    {
                                        "Waiting for console output…"
                                    } else {
                                        "Start the server to see console output."
                                    },
                                ),
                        )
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
            .when(online, |console| console.child(self.command_bar(p, cx)));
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
            .when_some(self.message.clone(), |ui, msg| {
                ui.child(
                    row()
                        .gap_1()
                        .flex_shrink_0()
                        .child(
                            design::scroll("overview-message")
                                .flex_1()
                                .min_w_0()
                                .max_h(px(58.))
                                .child(design::error(msg, cx)),
                        )
                        .child(
                            Button::new("dismiss-error")
                                .ghost()
                                .rounded_full()
                                .size(px(32.))
                                .p_0()
                                .accessibility_label("Dismiss message")
                                .child(glyph("icons/x.svg", p.muted, 16.))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.message = None;
                                    cx.notify();
                                })),
                        ),
                )
            })
            .child(console)
    }
}

impl Overview {
    fn command_bar(&self, p: Palette, cx: &Context<Self>) -> Div {
        row()
            .gap_2()
            .px_3()
            .py_1()
            .flex_shrink_0()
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
                div().flex_1().min_w_0().child(
                    Input::new(&self.input)
                        .h(px(Metrics::CONTROL_HEIGHT))
                        .aria_label("Minecraft command")
                        .appearance(false)
                        .prefix(
                            typography(TypeRole::Headline)
                                .text_color(p.accent)
                                .child("›"),
                        ),
                ),
            )
            .child(
                Button::new("send-command")
                    .rounded_full()
                    .size(px(32.))
                    .p_0()
                    .when(self.has_command, ButtonVariants::primary)
                    .disabled(!self.has_command || self.working)
                    .icon(Icon::empty().path("icons/arrow-up.svg"))
                    .accessibility_label("Send command")
                    .tooltip("Send command (Enter)")
                    .on_click(cx.listener(|this, _, w, cx| this.send(w, cx))),
            )
    }
}

fn player_metric(record: &Value, stats: &Value) -> (String, String) {
    let status = text(record, "status");
    if status != "Online" {
        return (
            "—".into(),
            match status {
                "Starting" | "Restarting" | "Stopping" => {
                    format!("Server {}", status.to_lowercase())
                }
                _ => "Server offline".into(),
            },
        );
    }
    let proxy = record["framework"] == "Velocity";
    let count = stats["playerCount"].as_u64().or_else(|| {
        if proxy {
            None
        } else {
            design::player_count(record)
        }
    });
    let Some(count) = count.filter(|_| stats["playersKnown"] != false) else {
        return ("—".into(), "Waiting for data".into());
    };
    if proxy {
        return (count.to_string(), "Connected to proxy".into());
    }
    let max = stats["maxPlayers"].as_u64().or_else(|| {
        text(record, "players")
            .split_once('/')?
            .1
            .trim()
            .parse()
            .ok()
    });
    let hint = match max.filter(|&n| n > 0) {
        Some(1) => "1 player slot".into(),
        Some(n) => format!("{n} player slots"),
        None => "Online now".into(),
    };
    (count.to_string(), hint)
}

/// The join address as a copy button; copying always gives the real address, even
/// while it is masked on screen.
fn address_chip(address: &str, hidden: bool, configured: bool, copied: bool, p: Palette) -> Button {
    let shown = if hidden {
        design::mask_address(address)
    } else {
        address.to_owned()
    };
    // Keep the port readable even if the hostname or its privacy mask is long.
    let (host, port) = shown
        .rsplit_once(':')
        .filter(|(_, port)| port.parse::<u16>().is_ok())
        .map_or((shown.as_str(), None), |(host, port)| {
            (host, Some(format!(":{port}")))
        });
    let ink = if copied { p.positive } else { p.text };
    Button::new("copy-address")
        .ghost()
        .rounded_full()
        .h(px(Metrics::CONTROL_HEIGHT))
        .px_4()
        .bg(p.panel)
        .flex_shrink_1()
        .min_w_0()
        .accessibility_label(if copied {
            "Address copied"
        } else {
            "Copy address"
        })
        .tooltip(if copied {
            "Address copied"
        } else if configured {
            "Copy configured address. Port changes take effect after restart."
        } else {
            "Copy address"
        })
        .child(
            row()
                .max_w_full()
                .gap_2()
                .child(if copied {
                    glyph("icons/check.svg", p.positive, 16.)
                } else {
                    glyph("icons/copy.svg", p.muted, 16.)
                })
                .min_w_0()
                .child(
                    row()
                        .min_w_0()
                        .child(
                            typography(TypeRole::Button)
                                .min_w_0()
                                .truncate()
                                .text_color(ink)
                                .child(host.to_owned()),
                        )
                        .when_some(port, |el, port| {
                            el.child(
                                typography(TypeRole::Button)
                                    .flex_shrink_0()
                                    .text_color(ink)
                                    .child(port),
                            )
                        }),
                ),
        )
}

#[cfg(test)]
mod tests {
    use super::player_metric;
    use serde_json::json;

    #[test]
    fn overview_prefers_live_counts_and_hides_unknown_or_old_stats() {
        let record = json!({"status":"Online","players":"4/16","framework":"Paper"});
        let live = json!({"playerCount":5,"maxPlayers":20,"playersKnown":true});
        assert_eq!(
            player_metric(&record, &live),
            ("5".into(), "20 player slots".into())
        );
        assert_eq!(
            player_metric(&record, &json!(null)),
            ("4".into(), "16 player slots".into())
        );
        let proxy = json!({"status":"Online","players":"0/50","framework":"Velocity"});
        assert_eq!(
            player_metric(&proxy, &live),
            ("5".into(), "Connected to proxy".into())
        );
        assert_eq!(
            player_metric(&proxy, &json!({"playersKnown":false,"playerCount":0})).0,
            "—"
        );
        assert_eq!(player_metric(&json!({"status":"Starting"}), &live).0, "—");
        assert_eq!(player_metric(&json!({"status":"Offline"}), &live).0, "—");
    }
}
