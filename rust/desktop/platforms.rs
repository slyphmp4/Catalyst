use super::{
    design::{Palette, TypeRole, capsule, scroll, typography},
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
        let mut list=column().gap_3()
            .child(typography(TypeRole::Headline).child("Velocity network"))
            .child(typography(TypeRole::Body).text_color(p.muted).child("Stop the proxy and the selected server to change routing. The primary server receives new players first. Only the proxy should be shared online."));
        if let Some(result) = &server.network_result {
            list = list.child(match result {
                Ok(msg) => typography(TypeRole::Subhead)
                    .text_color(p.positive)
                    .child(msg.clone()),
                Err(e) => typography(TypeRole::Subhead)
                    .text_color(p.danger)
                    .child(e.clone()),
            });
        }
        let mut rows = self
            .registry
            .read(cx)
            .records
            .iter()
            .filter(|s| {
                matches!(text(s, "framework"), "Paper" | "Purpur")
                    && s["proxyLink"]["proxyId"].as_str().is_none_or(|i| i == id)
            })
            .collect::<Vec<_>>();
        rows.sort_by_key(|r| (r["proxyLink"]["primary"] != true, r["proxyLink"].is_null()));
        if rows.is_empty() {
            list =
                list.child(typography(TypeRole::Subhead).child(
                    "Create a Paper or Purpur server running 1.19 or later to link it here.",
                ));
        }
        for (i, s) in rows.into_iter().enumerate() {
            let link = &s["proxyLink"];
            let linked = link["proxyId"] == *id;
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
            } else {
                format!("{} {}", text(s, "framework"), text(s, "version"))
            };
            let button = |action: &'static str, label: &'static str| {
                let target = text(s, "id").to_owned();
                capsule((action, i))
                    .ghost()
                    .label(label)
                    .disabled(disabled || !offline)
                    .on_click(cx.listener(move |this, _, w, cx| {
                        this.network_change(&target, action, w, cx)
                    }))
            };
            list = list.child(
                row()
                    .gap_3()
                    .p_3()
                    .rounded(px(14.))
                    .bg(p.inset)
                    .child(
                        column()
                            .gap_1()
                            .min_w_0()
                            .flex_1()
                            .child(
                                typography(TypeRole::RowTitle)
                                    .truncate()
                                    .child(text(s, "name").to_owned()),
                            )
                            .child(
                                typography(TypeRole::Footnote)
                                    .text_color(p.muted)
                                    .child(info),
                            ),
                    )
                    .child(design::status_pill(text(s, "status"), cx))
                    .when(linked && link["primary"] != true, |r| {
                        r.child(button("primary", "Make primary"))
                    })
                    .child(if linked {
                        button("detach", "Unlink")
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
        server.network_busy = true;
        server.network_result = None;
        let id = server.id.clone();
        run(
            self.service.clone(),
            "changeVelocityNetwork",
            json!([id,{"backendId":target,"type":action}]),
            w,
            cx,
            move |this, result, _, cx| {
                if let Some(server) = &mut this.server
                    && server.id == id
                {
                    server.network_busy = false;
                    server.network_result = Some(result.map(|_| "Routing saved.".to_owned()));
                    server.properties.update(cx, |v, cx| v.refresh(cx));
                }
            },
        );
        cx.notify();
    }
}
