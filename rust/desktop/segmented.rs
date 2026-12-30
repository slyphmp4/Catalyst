//! A segmented switch and its content share one animation clock.

use gpui_kit::{
    component::button::{Button, ButtonVariants},
    *,
};
use std::rc::Rc;

use super::{
    design::{Palette, TypeRole, row, typography},
    motion::{self, Frame},
};

const HEIGHT: f32 = 36.;
const PAD: f32 = 3.;

pub(super) fn segmented(
    id: &'static str,
    options: &[&'static str],
    selected: usize,
    width: f32,
    on_select: impl Fn(usize, &mut Window, &mut App) + 'static,
    window: &mut Window,
    cx: &mut App,
) -> (Div, Frame) {
    let p = Palette::of(cx);
    let selected = selected.min(options.len().saturating_sub(1));
    let frame = motion::selection((ElementId::from(id), "segments"), selected, window, cx);
    let on_select = Rc::new(on_select);
    let pill = div()
        .absolute()
        .top(px(PAD))
        .h(px(HEIGHT - PAD * 2.))
        .w(px(width))
        .rounded_full()
        .bg(p.raised)
        .border_1()
        .border_color(p.border)
        .left(px(PAD + frame.position * width));
    let bar = row()
        .relative()
        .h(px(HEIGHT))
        .p(px(PAD))
        .rounded_full()
        .bg(p.panel)
        .flex_shrink_0()
        .self_start()
        .child(pill)
        .children(options.iter().enumerate().map(|(index, label)| {
            let on_select = on_select.clone();
            Button::new((id, index))
                .ghost()
                .accessibility_label(*label)
                .aria_selected(index == selected)
                .rounded_full()
                .px_1()
                .w(px(width))
                .h(px(HEIGHT - PAD * 2.))
                .bg(transparent_black())
                .child(
                    typography(TypeRole::Footnote)
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(motion::mix(p.muted, p.text, frame.emphasis(index)))
                        .child(*label),
                )
                .on_click(move |_, window, cx| on_select(index, window, cx))
        }));
    (bar, frame)
}
