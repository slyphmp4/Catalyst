use super::{
    design::{Metrics, Palette, TypeRole, capsule, notice, scroll, typography},
    *,
};
use gpui_kit::{
    component::{
        Disableable,
        menu::{DropdownMenu, PopupMenuItem},
    },
    prelude::FluentBuilder,
};

pub(super) fn loader_menu<T: 'static>(
    selected: &str,
    versions: &[String],
    disabled: bool,
    cx: &Context<T>,
    set: impl Fn(&mut T, String) + Copy + 'static,
) -> impl IntoElement {
    let versions = versions.to_vec();
    let selected = selected.to_owned();
    let view = cx.weak_entity();
    capsule("loader-menu")
        .ghost()
        .disabled(disabled)
        .dropdown_caret(true)
        .label(format!("Loader · {selected}"))
        .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
            ["stable", "latest"]
                .into_iter()
                .chain(versions.iter().map(String::as_str))
                .fold(menu.max_h(px(320.)), |menu, s| {
                    let value = s.to_owned();
                    let view = view.clone();
                    menu.item(
                        PopupMenuItem::new(value.clone())
                            .checked(value == selected)
                            .on_click(move |_, _, cx| {
                                let _ = view.update(cx, |v, cx| {
                                    set(v, value.clone());
                                    cx.notify();
                                });
                            }),
                    )
                })
        })
}
pub(super) fn versions(result: Result<Value, String>) -> Result<Vec<String>, String> {
    let data = result?;
    if data["stale"] == true {
        return Err("Showing cached metadata. Reconnect before changing the loader.".into());
    }
    Ok(data["versions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| text(v, "version").to_owned())
        .collect())
}

impl Desktop {
    pub(super) fn network_panel(&self, server: &Server, record: &Value, cx: &Context<Self>) -> Div {
        let p = Palette::of(cx);
        let id = &server.id;
        let disabled = server.mutating(cx)
            || server.dirty(cx)
            || !matches!(text(record, "status"), "Offline" | "Idle");
        let mut rows = self
            .registry
            .read(cx)
            .records
            .iter()
            .filter(|s| {
                s["framework"] != "Velocity"
                    && s["proxyLink"]["proxyId"].as_str().is_none_or(|i| i == id)
            })
            .collect::<Vec<_>>();
        rows.sort_by_key(|r| {
            (
                r["proxyLink"].is_null(),
                r["proxyLink"]["primary"] != true,
                !catalyst::can_link_backend(text(r, "framework"), text(r, "version")),
            )
        });
        let linked_count = rows
            .iter()
            .filter(|s| s["proxyLink"]["proxyId"] == *id)
            .count();
        let online = rows
            .iter()
            .take(linked_count)
            .filter(|s| s["status"] == "Online" && record["status"] == "Online")
            .count();
        let proxy_id = id.clone();
        let mut list = column()
            .gap_3()
            .child(
                row()
                    .justify_between()
                    .gap_3()
                    .child(typography(TypeRole::Headline).child("Velocity network"))
                    .child(
                        capsule("create-for-proxy")
                            .primary()
                            .label("Create server")
                            .disabled(disabled)
                            .on_click(cx.listener(move |this, _, w, cx| {
                                this.fleet.update(cx, |fleet, cx| {
                                    fleet.create_for_proxy(proxy_id.clone(), w, cx)
                                });
                            })),
                    ),
            )
            .child(
                typography(TypeRole::Subhead)
                    .text_color(p.muted)
                    .child(if disabled {
                        "Stop the proxy and save any edits before changing routes."
                    } else {
                        "Players join the primary server first. Only share the proxy address."
                    }),
            )
            .child(
                row()
                    .gap_3()
                    .px_3()
                    .py_2()
                    .rounded(px(Metrics::CARD_RADIUS))
                    .bg(p.inset)
                    .child(
                        typography(TypeRole::RowTitle)
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .child(text(record, "name").to_owned()),
                    )
                    .child(
                        typography(TypeRole::Footnote)
                            .text_color(p.muted)
                            .child(format!("{linked_count} linked · {online} online")),
                    )
                    .child(design::status_pill(text(record, "status"), cx)),
            );
        if let Some(result) = &server.network_result {
            list = list.child(match result {
                Ok(msg) => notice(msg.clone(), p.positive, cx),
                Err(e) => notice(e.clone(), p.danger, cx),
            });
        }
        if rows.is_empty() {
            list =
                list.child(typography(TypeRole::Subhead).child(
                    "Create a Paper or Purpur server running 1.19 or later to link it here.",
                ));
        }
        for (i, s) in rows.into_iter().enumerate() {
            let link = &s["proxyLink"];
            let linked = link["proxyId"] == *id;
            let supported = catalyst::can_link_backend(text(s, "framework"), text(s, "version"));
            let target = text(s, "id").to_owned();
            let prompt = server.tunnel_prompt.as_ref() == Some(&target);
            if i == linked_count {
                list = list.child(
                    typography(TypeRole::Label)
                        .mt_2()
                        .child("Available servers"),
                );
            }
            let offline = matches!(text(s, "status"), "Offline" | "Idle");
            let info = if linked {
                format!(
                    "{} · 127.0.0.1:{} · {}",
                    text(link, "alias"),
                    link["port"],
                    if link["primary"] == true {
                        "Primary"
                    } else {
                        "Fallback"
                    }
                )
            } else if !supported {
                format!(
                    "{} {} · Linking requires Paper or Purpur 1.19 or later",
                    text(s, "framework"),
                    text(s, "version")
                )
            } else if !offline {
                "Stop this server to link it.".to_owned()
            } else {
                format!("{} {}", text(s, "framework"), text(s, "version"))
            };
            let button = |action: &'static str, label: &'static str| {
                let target = text(s, "id").to_owned();
                capsule((action, i))
                    .min_w(px(84.))
                    .flex_shrink_0()
                    .label(label)
                    .disabled(disabled || !offline || !supported)
                    .on_click(cx.listener(move |this, _, w, cx| {
                        this.network_change(&target, action, w, cx)
                    }))
            };
            list = list.child(
                row()
                    .gap_3()
                    .p_3()
                    .rounded(px(Metrics::CARD_RADIUS))
                    .bg(p.inset)
                    .child(
                        column()
                            .gap_1()
                            .min_w_0()
                            .flex_1()
                            .child(
                                typography(TypeRole::RowTitle)
                                    .id(("open-network-server", i))
                                    .cursor_pointer()
                                    .hover(|el| el.underline())
                                    .truncate()
                                    .child(text(s, "name").to_owned())
                                    .on_click(cx.listener(move |this, _, w, cx| {
                                        this.open_server(&target, false, w, cx)
                                    })),
                            )
                            .child(
                                typography(TypeRole::Footnote)
                                    .text_color(p.muted)
                                    .child(info),
                            ),
                    )
                    .child(
                        row()
                            .w(px(108.))
                            .flex_shrink_0()
                            .justify_center()
                            .child(design::status_pill(text(s, "status"), cx)),
                    )
                    .when(linked && link["primary"] != true, |r| {
                        r.child(button("primary", "Make primary"))
                    })
                    .child(if linked {
                        button("detach", "Unlink")
                    } else if prompt {
                        button("confirm-attach", "Stop tunnel & connect")
                    } else {
                        button("attach", "Link")
                    }),
            );
        }
        column()
            .size_full()
            .min_h_0()
            .child(scroll("network-list").child(list))
    }
    fn network_change(
        &mut self,
        target: &str,
        action: &'static str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(server) = self.server.as_mut() else {
            return;
        };
        if server.network_busy {
            return;
        }
        let stop_tunnel =
            action == "confirm-attach" && server.tunnel_prompt.as_deref() == Some(target);
        let action = if stop_tunnel { "attach" } else { action };
        let target = target.to_owned();
        server.tunnel_prompt = None;
        server.network_busy = true;
        server.network_result = None;
        let id = server.id.clone();
        run(
            self.service.clone(),
            "changeVelocityNetwork",
            json!([id,{"backendId":target,"type":action,"stopTunnel":stop_tunnel}]),
            w,
            cx,
            move |this, result, _, cx| {
                if let Some(server) = &mut this.server
                    && server.id == id
                {
                    server.network_busy = false;
                    server.network_result = Some(match result {
                        Ok(data) if data["code"] == "BACKEND_TUNNEL_ACTIVE" => {
                            server.tunnel_prompt = Some(target);
                            Err(text(&data, "error").to_owned())
                        }
                        Ok(_) => {
                            server.properties.update(cx, |v, cx| v.refresh(cx));
                            Ok(match action {
                                "attach" => "Server linked.",
                                "detach" => "Server disconnected.",
                                _ => "Primary server updated.",
                            }
                            .to_owned())
                        }
                        Err(e) => Err(e),
                    });
                }
            },
        );
        cx.notify();
    }
}
