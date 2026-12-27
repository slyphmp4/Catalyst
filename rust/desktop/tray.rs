use gpui_kit::{
    component::{
        WindowExt,
        dialog::{Dialog, DialogEntrance, DialogId},
    },
    *,
};

use super::design::{Metrics, Palette, TypeRole};

pub(super) trait TrayExt {
    fn open_tray<F>(&mut self, cx: &mut App, build: F) -> DialogId
    where
        F: Fn(Dialog, &mut Window, &mut App) -> Dialog + 'static;
}

impl TrayExt for Window {
    fn open_tray<F>(&mut self, cx: &mut App, build: F) -> DialogId
    where
        F: Fn(Dialog, &mut Window, &mut App) -> Dialog + 'static,
    {
        self.open_dialog(cx, move |dialog, window, cx| {
            build(surface(dialog, window, cx).centered(), window, cx)
        })
    }
}

/// Shared shape and typography. Search pins the top so filtering results
/// can't move the text field under the pointer.
pub(super) fn surface(dialog: Dialog, window: &Window, cx: &App) -> Dialog {
    let p = Palette::of(cx);
    let viewport = window.viewport_size();
    let tray = dialog
        .width((viewport.width - px(Metrics::TRAY_OUTER_INSET * 2.)).min(px(480.)))
        .entrance(DialogEntrance::FadeSlide)
        .rounded(px(Metrics::TRAY_RADIUS))
        .bg(p.tray)
        .border_0()
        .shadow(Vec::new())
        .pt(px(Metrics::TRAY_ACTION_INSET))
        .pb(px(Metrics::TRAY_ACTION_INSET))
        .px(px(Metrics::TRAY_TEXT_INSET));
    TypeRole::Body.style(tray)
}
