use super::super::search_field;
use super::*;
use crate::desktop::design::action_enabled;
use crate::desktop::motion::{self, Frame, label::MorphLabel};

fn message(text: impl Into<SharedString>, color: Hsla) -> Div {
    typography(TypeRole::Footnote)
        .text_color(color)
        .child(text.into())
}

/// A filled text field. Fields in the create flow need a visible surface so they read as
/// editable, unlike the borderless inputs this replaced.
fn naked_input(input: &Entity<InputState>, label: &'static str, busy: bool, p: Palette) -> Input {
    TypeRole::RowTitle.style(
        Styled::h(Input::new(input), px(Metrics::CONTROL_HEIGHT))
            .aria_label(label)
            .disabled(busy)
            .bg(p.background)
            .border_color(p.border)
            .rounded(px(10.))
            .px_3(),
    )
}

fn input_label(label: &'static str, input: &Entity<InputState>, p: Palette, busy: bool) -> Div {
    let input = input.clone();
    typography(TypeRole::Subhead)
        .pb(px(6.))
        .text_color(p.muted)
        .child(div().id(label).child(label).when(!busy, |el| {
            el.on_click(move |_, window, cx| input.focus_handle(cx).focus(window, cx))
        }))
}

impl Editor {
    fn name_field(&self, p: Palette, cx: &Context<Self>) -> Div {
        let name = self.name.as_ref().expect("named server editor");
        column()
            .child(input_label("Name", name, p, self.busy))
            .child(naked_input(name, "Server Name", self.busy, p))
            .when(self.invalid == Some(Field::Name), |el| {
                el.children(
                    self.name(cx)
                        .err()
                        .map(|problem| message(problem, p.danger)),
                )
            })
    }

    fn software_choices(&self, create: &Create, p: Palette, cx: &Context<Self>) -> Div {
        column().gap_1().children(SOFTWARE.map(|(option, detail)| {
            let selected = option == create.software;
            Button::new(option)
                .ghost()
                .rounded(px(11.))
                .h(px(42.))
                .w_full()
                .px_3()
                .aria_selected(selected)
                .accessibility_label(format!("{option}, {detail}"))
                .when(selected, |el| {
                    el.bg(p.accent.opacity(0.10))
                        .track_focus(&create.software_focus)
                })
                .child(
                    row()
                        .w_full()
                        .gap_3()
                        .child(
                            typography(TypeRole::RowTitle)
                                .w(px(90.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(option),
                        )
                        .child(
                            typography(TypeRole::Subhead)
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_color(p.muted)
                                .child(detail),
                        )
                        .when(selected, |el| {
                            el.child(Icon::new(IconName::Check).text_color(p.accent))
                        }),
                )
                .on_click(cx.listener(move |this, _, w, cx| this.software(option, w, cx)))
        }))
    }

    /// The version step is a pick list: the newest release is preselected and the filter
    /// narrows the list. Typing a version is only offered when the list can't load.
    fn version_field(&self, create: &Create, p: Palette, cx: &Context<Self>) -> Div {
        let mut body = column().gap_2();
        if self.invalid == Some(Field::Version) {
            body = body.children(
                self.version(cx)
                    .err()
                    .map(|problem| message(problem, p.danger)),
            );
        }
        if create.software == "Velocity" {
            body = body.child(
                Checkbox::new("proxy-snapshots")
                    .label("Show snapshots")
                    .checked(create.snapshots)
                    .on_change(cx.listener(|this, checked, w, cx| {
                        if let Some(c) = &mut this.create {
                            c.snapshots = *checked;
                            c.version.update(cx, |v, cx| v.set_value("", w, cx));
                        }
                        this.load_versions(w, cx)
                    })),
            );
        }
        match &create.catalog {
            Load::Loading => body.child(message("Loading versions…", p.muted)),
            Load::Failed(problem) => body
                .child(naked_input(
                    &create.version,
                    if create.software == "Velocity" {
                        "Velocity Version"
                    } else {
                        "Minecraft Version"
                    },
                    self.busy,
                    p,
                ))
                .child(message(problem.clone(), p.danger))
                .child(
                    row().child(
                        capsule("fleet-retry-versions")
                            .ghost()
                            .label("Retry")
                            .on_click(cx.listener(|this, _, w, cx| this.load_versions(w, cx))),
                    ),
                ),
            Load::Ready(catalog) => {
                let query = create.query.read(cx).value();
                let current = create.version.read(cx).value();
                let mut choices = catalog
                    .iter()
                    .enumerate()
                    .filter(|(_, version)| version.contains(query.trim()))
                    .peekable();
                let list = scroll("fleet-version-list")
                    .track_scroll(&create.versions_scroll)
                    .gap(px(2.))
                    .flex_none()
                    .h(px(if create.software == "Velocity" {
                        202.
                    } else {
                        242.
                    }));
                let list =
                    if choices.peek().is_none() {
                        list.child(column().items_center().justify_center().size_full().child(
                            message("No matching versions. Try a shorter search.", p.muted),
                        ))
                    } else {
                        list.children(choices.map(|(index, version)| {
                            let selected = version.as_str() == current.trim();
                            let version = version.clone();
                            Button::new(("fleet-version", index))
                                .ghost()
                                .rounded(px(10.))
                                .h(px(38.))
                                .w_full()
                                .flex_shrink_0()
                                .aria_selected(selected)
                                .accessibility_label(version.clone())
                                .when(selected, |el| el.bg(p.accent.opacity(0.10)))
                                .child(
                                    row()
                                        .w_full()
                                        .justify_between()
                                        .child(
                                            typography(TypeRole::RowTitle).child(version.clone()),
                                        )
                                        .when(selected, |el| {
                                            el.child(
                                                Icon::new(IconName::Check).text_color(p.accent),
                                            )
                                        }),
                                )
                                .on_click(cx.listener(move |this, _, w, cx| {
                                    if let Some(create) = &mut this.create {
                                        create.select(&version, w, cx);
                                    }
                                    this.invalid = None;
                                    cx.notify();
                                }))
                        }))
                    };
                body.child(
                    search_field(&create.query, "Filter versions", p)
                        .bg(p.background)
                        .border_color(p.border),
                )
                .child(list)
            }
        }
    }

    fn resources(&self, create: &Create, p: Palette, cx: &Context<Self>) -> Div {
        let mut memory = column().gap_1();
        match &create.limit {
            Load::Loading => memory = memory.child(message("Checking available memory…", p.muted)),
            Load::Failed(problem) => {
                memory = memory.child(message(problem.clone(), p.danger)).child(
                    row().child(
                        capsule("fleet-memory-retry")
                            .ghost()
                            .label("Retry memory check")
                            .on_click(cx.listener(|this, _, w, cx| this.load_memory(w, cx))),
                    ),
                );
            }
            Load::Ready(max) => {
                memory = memory
                    .child(input_label("Memory (MB)", &create.ram, p, self.busy))
                    .child(
                        row()
                            .gap_2()
                            .flex_wrap()
                            .child(div().w(px(110.)).child(naked_input(
                                &create.ram,
                                "Memory (MB)",
                                self.busy,
                                p,
                            )))
                            .child(match self.heap(cx) {
                                Ok(value) => message(
                                    format!(
                                        "{} · Up to {max} MB",
                                        crate::desktop::design::ram(value)
                                    ),
                                    p.muted,
                                ),
                                Err(_) => message(
                                    format!("Enter a whole number from 512 to {max} MB."),
                                    p.danger,
                                ),
                            }),
                    );
            }
        }
        column()
            .gap(px(Metrics::GRID_GUTTER))
            .child(self.name_field(p, cx))
            .child(memory)
            .when(create.software == "Fabric", |el| {
                el.child(row().child(crate::desktop::platforms::loader_menu(
                    &create.loader, &create.loaders, self.busy, cx, |this, selection| {
                        if let Some(c) = &mut this.create {
                            c.loader = selection;
                        }
                    }
                )))
            })
            .when(create.software == "Cardboard", |el| {
                el.child(message(
                    "Cardboard and Fabric API are managed together. Mods and plugins have separate catalogs.",
                    p.muted,
                ))
            })
            .when(create.software == "Velocity", |el| {
                el.child(message(
                    "The proxy starts on a local port. Link game servers in Network.",
                    p.muted,
                ))
            })
            .when(!create.proxies.is_empty(), |el| {
                let mut candidates = row().flex_wrap().gap_1();
                for (i,s) in create.proxies.iter().enumerate() {
                    let id = text(s,"id").to_owned();
                    let selected = create.proxy.as_ref() == Some(&id);
                    candidates = candidates.child(
                        Checkbox::new(("proxy", i))
                            .label(format!("Link to {}", text(s,"name")))
                            .checked(selected)
                            .disabled(self.busy)
                            .on_change(cx.listener(move |this,checked:&bool,_,cx|{
                                if let Some(c) = &mut this.create {
                                    c.proxy = checked.then(||id.clone());
                                }
                                cx.notify();
                            })),
                    );
                }
                el.child(candidates)
            })
            .when(create.software != "Velocity", |el| el.child(
                row()
                    .gap_2()
                    .child(
                        Checkbox::new("fleet-accept-eula")
                            .checked(create.eula)
                            .label("I accept the Minecraft EULA")
                            .disabled(self.busy)
                            .on_change(cx.listener(|this, checked, _, cx| {
                                if let Some(create) = &mut this.create {
                                    create.eula = *checked;
                                    this.invalid = None;
                                }
                                cx.notify();
                            })),
                    )
                    .child(
                        div()
                            .id("fleet-read-eula")
                            .cursor_pointer()
                            .text_color(p.accent)
                            .hover(|el| el.opacity(0.75))
                            .child(typography(TypeRole::Subhead).child("Read"))
                            .on_click(|_, _, cx| cx.open_url("https://www.minecraft.net/eula")),
                    ),
            ))
            .when(self.invalid == Some(Field::Eula), |el| el.child(message("Accept the Minecraft EULA to create this server.", p.danger)))
            .when(matches!(create.software, "Paper" | "Purpur"|"Cardboard"), |el| {
                el.child(
                    Checkbox::new("fleet-enable-analytics")
                        .checked(create.analytics)
                        .label("Enable Catalyst Analytics")
                        .disabled(self.busy)
                        .on_change(cx.listener(|this, checked, _, cx| {
                            if let Some(create) = &mut this.create {
                                create.analytics = *checked;
                            }
                            cx.notify();
                        })),
                )
            })
    }

    /// Step progress only; going back and cancelling live in the footer buttons.
    fn step_nav(&self, create: &Create, p: Palette, frame: Frame, cx: &Context<Self>) -> Div {
        let step = format!("Step {} of {}", create.step as usize + 1, Step::ALL.len());
        let context = match create.step {
            Step::Software => "Create server".to_owned(),
            Step::Version => create.software.to_owned(),
            Step::Setup => format!(
                "{} · {}",
                create.software,
                create.version.read(cx).value().trim()
            ),
        };
        row()
            .gap_3()
            .child(
                row()
                    .id("fleet-step-progress")
                    .role(Role::Group)
                    .aria_label(step.clone())
                    .gap_1()
                    .children(Step::ALL.map(|step| {
                        let emphasis = frame.emphasis(step as usize);
                        div()
                            .h_1()
                            .w(px(16. + 16. * emphasis))
                            .rounded_full()
                            .bg(motion::mix(p.track, p.accent, emphasis))
                    })),
            )
            .child(message(step, p.muted))
            .child(div().flex_1())
            .child(message(context, p.muted).max_w(px(216.)).truncate())
    }

    fn create_step(&self, create: &Create, p: Palette, cx: &Context<Self>) -> Div {
        let body = match create.step {
            Step::Software => self.software_choices(create, p, cx),
            Step::Version => self.version_field(create, p, cx),
            Step::Setup => self.resources(create, p, cx),
        };
        column()
            .gap_3()
            .child(typography(TypeRole::Title).child(create.step.title()))
            .child(body)
    }

    fn creation_progress(&self, create: &Create, p: Palette) -> Div {
        let details = create.progress.as_ref();
        let percent = details.and_then(|progress| progress["percent"].as_f64());
        let status = details
            .map(|progress| text(progress, "message"))
            .filter(|message| !message.is_empty())
            .unwrap_or("Preparing your server…");
        column()
            .gap_2()
            .child(
                Progress::new("fleet-creation-progress")
                    .loading(percent.is_none())
                    .value(percent.unwrap_or_default().clamp(0., 100.) as f32),
            )
            .child(message(
                percent.map_or_else(
                    || status.to_owned(),
                    |value| format!("{status} · {value:.0}%"),
                ),
                p.muted,
            ))
    }
}

impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        let mut body = match (&self.operation, &self.create) {
            (_, Some(create)) => self.create_step(create, p, cx),
            (Operation::Delete(_, name), None) => column().child(
                typography(TypeRole::Body)
                    .text_color(p.text)
                    .bg(p.danger.opacity(0.15))
                    .rounded(px(Metrics::FIELD_RADIUS))
                    .p_4()
                    .child(format!(
                        "This permanently deletes {name} and its server files."
                    )),
            ),
            (Operation::Import(path), None) => column()
                .gap(px(Metrics::GRID_GUTTER))
                .child(
                    column()
                        .gap_1()
                        .child(typography(TypeRole::Label).child("Selected archive"))
                        .child(
                            typography(TypeRole::Subhead)
                                .text_color(p.muted)
                                .child(path.clone()),
                        ),
                )
                .child(self.name_field(p, cx)),
            (Operation::Rename(_, name), None) => column()
                .gap(px(Metrics::GRID_GUTTER))
                .child(
                    typography(TypeRole::Body)
                        .text_color(p.muted)
                        .child(format!("Choose a new name for {name}.")),
                )
                .child(self.name_field(p, cx)),
            (Operation::Create(_), None) => unreachable!("create editor has create fields"),
        };
        if let Some(problem) = &self.problem {
            body = body.child(div().pt_2().child(message(problem.clone(), p.danger)));
        }
        if self.busy
            && let Some(create) = &self.create
        {
            body = body.child(div().pt_2().child(self.creation_progress(create, p)));
        }

        let step = self.create.as_ref().map(|create| create.step);
        let ready = match step {
            Some(Step::Software) => true,
            Some(Step::Version) => self.version(cx).is_ok(),
            Some(Step::Setup) => {
                self.name(cx).is_ok()
                    && self.heap(cx).is_ok()
                    && self
                        .create
                        .as_ref()
                        .is_some_and(|c| eula_ready(c.software, c.eula))
            }
            None => matches!(self.operation, Operation::Delete(..)) || self.name(cx).is_ok(),
        };
        let back = step.is_some_and(|step| step.previous().is_some());
        let final_step = step.is_none_or(|step| step == Step::Setup);
        let commit = self.operation.action_label();
        let destructive = matches!(self.operation, Operation::Delete(..));
        let action = capsule("fleet-editor-submit")
            .flex_1()
            .min_w_0()
            .accessibility_label(if final_step { commit } else { "Continue" })
            .when(step.is_some(), |button| {
                button.child(MorphLabel {
                    without: "Continue",
                    with: commit,
                    selected: final_step,
                    changed_at: self
                        .create
                        .as_ref()
                        .and_then(|create| create.label_changed_at),
                })
            })
            .when(step.is_none(), |button| button.label(commit))
            .loading(self.busy)
            .when(destructive, ButtonVariants::danger)
            .when(!destructive, ButtonVariants::primary);
        let action = action_enabled(action, ready && !self.busy, p)
            .on_click(cx.listener(|this, _, w, cx| this.primary(w, cx)));
        // Body, progress and buttons share one inset so their left edges line up.
        let text_inset = if step.is_some() {
            Metrics::FOCUS_CONTROL_INSET - Metrics::TRAY_TEXT_INSET
        } else {
            0.
        };
        let progress = if let Some(create) = &self.create {
            let frame = motion::selection("fleet-step", create.step as usize, window, cx);
            body = frame.panel(body);
            Some(self.step_nav(create, p, frame, cx).px(px(text_inset)))
        } else {
            None
        };
        column()
            .min_h_0()
            .gap(px(Metrics::GRID_GUTTER))
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, w, cx| {
                if this.busy || event.keystroke.modifiers.modified() {
                    return;
                }
                let key = event.keystroke.key.as_str();
                if key == "escape" {
                    this.leading(w, cx);
                    cx.stop_propagation();
                } else if let Some(create) = &this.create
                    && create.step == Step::Software
                    && create.software_focus.is_focused(w)
                {
                    let current = SOFTWARE
                        .iter()
                        .position(|(name, _)| *name == create.software)
                        .unwrap_or_default();
                    match key {
                        "up" => this.software(
                            SOFTWARE[(current + SOFTWARE.len() - 1) % SOFTWARE.len()].0,
                            w,
                            cx,
                        ),
                        "down" => this.software(SOFTWARE[(current + 1) % SOFTWARE.len()].0, w, cx),
                        "enter" => this.primary(w, cx),
                        _ => return,
                    }
                    cx.stop_propagation();
                }
            }))
            .children(progress)
            .child(
                scroll((
                    "fleet-editor-body",
                    step.map_or(0, |step| step as usize + 1),
                ))
                .flex_none()
                .max_h((window.viewport_size().height - px(180.)).min(px(480.)))
                .px(px(text_inset))
                .child(body),
            )
            .child(
                row()
                    .px(px(text_inset))
                    .gap(px(Metrics::GRID_GUTTER))
                    .child(
                        capsule("fleet-editor-cancel")
                            .flex_1()
                            .min_w_0()
                            .label(if back { "Back" } else { "Cancel" })
                            .disabled(self.busy)
                            .on_click(cx.listener(|this, _, w, cx| this.leading(w, cx))),
                    )
                    .child(action),
            )
    }
}
