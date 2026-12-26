use gpui_kit::*;
use std::{
    sync::LazyLock,
    time::{Duration, Instant},
};

pub(super) mod label;

/// Match the fork's 160 ms, 5 px surface entrance. A refresh on the current
/// route must leave the scroll offset, keyboard focus and layout undisturbed.
#[derive(Default)]
pub(super) struct Route(Option<Instant>);

impl Route {
    pub fn enter(&mut self) {
        self.0 = Some(Instant::now());
    }

    pub fn style(&self, element: Div, window: &mut Window, cx: &App) -> Div {
        let Some(started) = self.0 else {
            return element;
        };
        let t = started.elapsed().as_secs_f32() / 0.160;
        if t >= 1. || cx.reduce_motion() {
            return element;
        }
        let progress = surface_ease(t);
        window.request_animation_frame();
        element
            .relative()
            .top(px(5. * (1. - progress)))
            .opacity(progress)
    }
}

// Solve the x component of cubic-bezier(0.22, 1, 0.36, 1) before sampling y.
fn surface_ease(t: f32) -> f32 {
    let mut u = t.clamp(0., 1.);
    for _ in 0..5 {
        let x = u * (0.66 + u * (-0.24 + u * 0.58));
        let slope = 0.66 + u * (-0.48 + u * 1.74);
        u = (u - (x - t) / slope).clamp(0., 1.);
    }
    1. - (1. - u).powi(3)
}

pub(super) struct Transition {
    started: Option<Instant>,
    distance: f32,
}

impl Default for Transition {
    fn default() -> Self {
        Self {
            started: None,
            distance: 0.,
        }
    }
}

impl Transition {
    pub fn to(&mut self, distance: f32) {
        self.started = Some(Instant::now());
        self.distance = distance;
    }

    pub fn style(&self, element: Div, window: &mut Window, cx: &App) -> Div {
        let Some(elapsed) = self.started.map(|t| t.elapsed()) else {
            return element;
        };
        if cx.reduce_motion() || elapsed >= Duration::from_millis(300) {
            return element;
        }
        let millis = elapsed.as_secs_f32() * 1000.;
        let fade = ((millis - 40.) / 200.).clamp(0., 1.);
        let element = element.opacity(1. - (1. - fade).powi(3));
        window.request_animation_frame();
        element
            .relative()
            .left(px(self.distance * (1. - critical(millis / 300.))))
    }
}

fn critical(t: f32) -> f32 {
    let x = 7.5 * t.clamp(0., 1.);
    (1. - (1. + x) * (-x).exp()) / (1. - 8.5 * (-7.5_f32).exp())
}

/// The dashboard count starts settled and retargets from its currently visible value.
pub(super) fn count(value: usize) -> impl IntoElement {
    use super::design::{TypeRole, typography};
    static FEATURES: LazyLock<FontFeatures> =
        LazyLock::new(|| FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)])));
    let tabular = FEATURES.clone();
    typography(TypeRole::Balance)
        .font_features(tabular)
        .with_spring(
            "live-count",
            SpringAnimation::new(SpringConfig::new(100., 22., 1.))
                .to(value as f32)
                .with_epsilon(0.01),
            |view, number| view.child(format!("{number:.0}")),
        )
}

/// Lets an element fade in while rising a few pixels. `index` staggers siblings, so a
/// list builds itself top to bottom instead of popping in at once.
pub(super) fn rise(id: impl Into<ElementId>, index: usize, element: Div) -> AnyElement {
    let delay = (index.min(8) as f32) * 45.;
    let total = 300. + delay;
    element
        .relative()
        .with_animation(
            id,
            Animation::new(Duration::from_millis(total as u64)),
            move |element, t| {
                let local = ((t * total - delay) / 300.).clamp(0., 1.);
                let eased = 1. - (1. - local).powi(3);
                element.opacity(eased).top(px(10. * (1. - eased)))
            },
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::{critical, surface_ease};

    #[::core::prelude::v1::test]
    fn native_route_matches_surface_enter_curve() {
        assert_eq!(surface_ease(0.), 0.);
        assert_eq!(surface_ease(1.), 1.);
        // At Bezier parameter 0.5 the control points give x=.3425 and y=.875.
        assert!((surface_ease(0.3425) - 0.875).abs() < 0.00001);
        for i in 0..100 {
            assert!(surface_ease(i as f32 / 100.) <= surface_ease((i + 1) as f32 / 100.));
        }
    }

    #[::core::prelude::v1::test]
    fn route_spring_stays_within_the_travel_distance() {
        assert_eq!(critical(0.), 0.);
        assert!((critical(1.) - 1.).abs() < 0.00001);
        let mut last = 0.;
        for step in 1..=100 {
            let value = critical(step as f32 / 100.);
            assert!(value >= last && value <= 1.00001);
            last = value;
        }
    }
}
