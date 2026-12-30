use super::*;
use crate::desktop::design::action_enabled;

impl Files {
    pub(super) fn render_editor(&self, cx: &mut Context<Self>) -> Div {
        let p = Palette::of(cx);
        let ready = self.ready();
        let shell = column().gap(px(Metrics::TITLE_GAP)).min_h_0().min_w_0();
        let Some(editor) = &self.editor else {
            return shell
                .items_center()
                .justify_center()
                .rounded(px(16.))
                .bg(p.panel)
                .min_h(px(160.))
                .child(
                    Icon::new(IconName::FileText)
                        .size(px(26.))
                        .text_color(p.tertiary),
                )
                .children(
                    self.editor_error
                        .as_ref()
                        .map(|message| error(message.clone(), cx)),
                )
                .child(typography(TypeRole::Subhead).text_color(p.muted).child(
                    self.reading.as_ref().map_or_else(
                        || "Pick a file to edit it here.".into(),
                        |path| format!("Opening {path}"),
                    ),
                ));
        };
        let too_large = editor.input.read(cx).text().len() > EDIT_LIMIT;
        let dirty = editor.dirty();
        let unreadable = editor.unreadable_chars(cx);
        let status: SharedString = if let Some(path) = &self.reading {
            format!("Opening {path}").into()
        } else if self.saving {
            "Saving file".into()
        } else if dirty {
            "Unsaved changes".into()
        } else if self.saved {
            "File saved.".into()
        } else {
            "".into()
        };
        let controls = row()
            .gap_2()
            .child(
                capsule("reload-file")
                    .ghost()
                    .size(px(36.))
                    .p_0()
                    .icon(IconName::RefreshCw)
                    .accessibility_label("Reload file")
                    .tooltip("Reload file from disk")
                    .disabled(!ready)
                    .on_click(cx.listener(|this, _, window, cx| this.reload(window, cx))),
            )
            .child(
                action_enabled(
                    capsule("save-file").primary().label("Save"),
                    ready && dirty && !too_large && !unreadable,
                    p,
                )
                .tooltip("Save file (Ctrl+S)")
                .on_click(cx.listener(|this, _, window, cx| this.save(window, cx))),
            );
        let input = Editor::new(&editor.input)
            .bordered(false)
            .bg(p.inset)
            .rounded(px(Metrics::FIELD_RADIUS))
            .aria_label("File contents")
            .readonly(!ready)
            .h(relative(1.));
        shell
            .child(
                row()
                    .gap_2()
                    .justify_between()
                    .child(
                        column()
                            .flex_1()
                            .min_w_0()
                            .child(
                                typography(TypeRole::Label)
                                    .truncate()
                                    .child(editor.path.clone()),
                            )
                            .when(!status.is_empty(), |el| el.child(
                                typography(TypeRole::Subhead)
                                    .truncate()
                                    .text_color(
                                        if dirty && !self.saving && self.reading.is_none() {
                                            p.warning
                                        } else {
                                            p.muted
                                        },
                                    )
                                    .child(status),
                            )),
                    )
                    .child(controls.flex_shrink_0()),
            )
            .children(
                self.editor_error
                    .as_ref()
                    .map(|message| error(message.clone(), cx)),
            )
            .when(unreadable, |el| {
                el.child(error(
                    "Some characters could not be read. Replace each � or convert the file to UTF-8 before saving.",
                    cx,
                ))
            })
            .when(editor.lossy && !unreadable, |el| {
                el.child(typography(TypeRole::Subhead).text_color(p.muted).child("Saving will convert this file to UTF-8."))
            })
            .when(too_large, |el| {
                el.child(error("File must be 2 MB or smaller to save.", cx))
            })
            .child(
                div()
                    .min_h_0()
                    .flex_1()
                    .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                        let key = &event.keystroke;
                        if key.key == "s"
                            && (key.modifiers.platform || key.modifiers.control)
                            && !key.modifiers.shift
                            && !key.modifiers.alt
                            && this.editor.as_ref().is_some_and(OpenFile::dirty)
                        {
                            this.save(window, cx);
                            cx.stop_propagation();
                        }
                    }))
                    .child(input),
            )
    }
}
