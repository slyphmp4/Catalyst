//! An on/off switch in the style of the system settings apps: the thumb glides with a
//! short ease-out and the track crossfades with it, with no spring overshoot and no
//! tinted press state.

use std::{rc::Rc, time::Duration};

use gpui_kit::{prelude::FluentBuilder as _, *};

use super::design::Palette;

const WIDTH: f32 = 44.;
const HEIGHT: f32 = 26.;
const INSET: f32 = 3.;
const THUMB: f32 = HEIGHT - INSET * 2.;
const DURATION: Duration = Duration::from_millis(200);

type Handler = Rc<dyn Fn(&bool, &mut Window, &mut App)>;

#[derive(IntoElement)]
pub struct Toggle {
    id: ElementId,
    label: Option<SharedString>,
    checked: bool,
    disabled: bool,
    on_change: Option<Handler>,
}

impl Toggle {
    pub fn new(id: impl Into<ElementId>) -> Self {
        Self {
            id: id.into(),
            label: None,
            checked: false,
            disabled: false,
            on_change: None,
        }
    }

    pub fn accessibility_label(mut self, label: impl Into<SharedString>) -> Self {
        self.label = Some(label.into());
        self
    }

    pub fn checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn on_change(mut self, handler: impl Fn(&bool, &mut Window, &mut App) + 'static) -> Self {
        self.on_change = Some(Rc::new(handler));
        self
    }
}

impl RenderOnce for Toggle {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let p = Palette::of(cx);
        let on = super::motion::glide(
            (self.id.clone(), "toggle-glide"),
            usize::from(self.checked),
            DURATION,
            window,
            cx,
        )
        .position;
        let track = super::motion::mix(p.track, p.accent, on);
        let travel = WIDTH - INSET * 2. - THUMB;

        let checked = self.checked;
        let on_change = self.on_change.clone();
        div()
            .id(self.id)
            .role(Role::Switch)
            .aria_toggled(if checked {
                Toggled::True
            } else {
                Toggled::False
            })
            .when_some(self.label, |el, label| el.aria_label(label))
            .relative()
            .flex_shrink_0()
            .w(px(WIDTH))
            .h(px(HEIGHT))
            .rounded_full()
            .bg(track)
            .when(self.disabled, |el| el.opacity(0.45))
            .when(!self.disabled, |el| {
                el.cursor_pointer().on_click(move |_, window, cx| {
                    if let Some(handler) = &on_change {
                        handler(&!checked, window, cx);
                    }
                })
            })
            .child(
                div()
                    .absolute()
                    .top(px(INSET))
                    .left(px(INSET + travel * on))
                    .size(px(THUMB))
                    .rounded_full()
                    .bg(white())
                    .shadow(vec![BoxShadow {
                        color: black().opacity(0.18),
                        offset: point(px(0.), px(1.)),
                        blur_radius: px(3.),
                        spread_radius: px(0.),
                        inset: false,
                    }]),
            )
    }
}
