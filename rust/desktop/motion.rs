use gpui_kit::*;
use std::{
    sync::LazyLock,
    time::{Duration, Instant},
};

pub(super) mod label;

const TRAVEL: Duration = Duration::from_millis(260);

/// Keep positions in item units so resizing the window during a glide doesn't
/// change which label the indicator follows.
#[derive(Clone, Copy)]
struct Glide {
    from: f32,
    target: usize,
    since: Option<Instant>,
}

#[derive(Clone, Copy)]
pub(super) struct Frame {
    pub position: f32,
    pub progress: f32,
    direction: f32,
}

impl Glide {
    fn settled(target: usize) -> Self {
        Self {
            from: target as f32,
            target,
            since: None,
        }
    }

    fn sample(self, now: Instant, duration: Duration) -> Frame {
        let t = self.since.map_or(1., |since| {
            (now.saturating_duration_since(since).as_secs_f32() / duration.as_secs_f32()).min(1.)
        });
        // Zero velocity at each end, a short acceleration and a longer ease out.
        let progress = 1. - (1. - t).powi(4) * (1. + 4. * t);
        let distance = self.target as f32 - self.from;
        Frame {
            position: self.from + distance * progress,
            progress,
            direction: distance.signum(),
        }
    }

    fn advance(&mut self, target: usize, now: Instant, duration: Duration, reduced: bool) -> Frame {
        if reduced {
            *self = Self::settled(target);
        } else if self.target != target {
            let from = self.sample(now, duration).position;
            *self = Self {
                from,
                target,
                since: Some(now),
            };
        }
        let frame = self.sample(now, duration);
        if frame.progress >= 1. {
            *self = Self::settled(target);
        }
        frame
    }
}

impl Frame {
    /// Move only the incoming surface. Keep controls, focus and scroll state live
    /// throughout, including the first frame after a click.
    pub fn panel(self, element: Div) -> Div {
        if self.progress >= 1. {
            return element;
        }
        element
            .relative()
            .left(px(self.direction * 16. * (1. - self.progress)))
            .opacity(0.35 + 0.65 * self.progress)
    }

    pub fn page(self, element: Div) -> Div {
        if self.progress >= 1. {
            return element;
        }
        element
            .relative()
            .top(px(9. * (1. - self.progress)))
            .opacity(0.4 + 0.6 * self.progress)
    }

    pub fn emphasis(self, index: usize) -> f32 {
        (1. - (self.position - index as f32).abs()).max(0.)
    }
}

pub(super) fn selection(
    id: impl Into<ElementId>,
    target: usize,
    window: &mut Window,
    cx: &mut App,
) -> Frame {
    glide(id, target, TRAVEL, window, cx)
}

pub(super) fn glide(
    id: impl Into<ElementId>,
    target: usize,
    duration: Duration,
    window: &mut Window,
    cx: &mut App,
) -> Frame {
    window.with_global_id(id.into(), |key, window| {
        window.with_element_state(key, |previous: Option<Glide>, window| {
            let mut glide = previous.unwrap_or_else(|| Glide::settled(target));
            let frame = glide.advance(target, Instant::now(), duration, cx.reduce_motion());
            if glide.since.is_some() {
                window.request_animation_frame();
            }
            (frame, glide)
        })
    })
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
    typography(TypeRole::Stat)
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
pub(super) fn rise(id: impl Into<ElementId>, index: usize, element: Div, cx: &App) -> AnyElement {
    // Don't attach a per-frame animation to every entry in a long catalog.
    if index >= 6 || cx.reduce_motion() {
        return element.into_any_element();
    }
    let delay = index as f32 * 22.;
    let total = 230. + delay;
    element
        .relative()
        .with_animation(
            id,
            Animation::new(Duration::from_millis(total as u64)),
            move |element, t| {
                let local = ((t * total - delay) / 230.).clamp(0., 1.);
                let eased = 1. - (1. - local).powi(3);
                element
                    .opacity(0.25 + 0.75 * eased)
                    .top(px(6. * (1. - eased)))
            },
        )
        .into_any_element()
}

/// Blends two colors in RGB, so the track passes through a clean mid tone.
pub(super) fn mix(from: Hsla, to: Hsla, amount: f32) -> Hsla {
    let (a, b) = (Rgba::from(from), Rgba::from(to));
    let lerp = |x: f32, y: f32| x + (y - x) * amount;
    Hsla::from(Rgba {
        r: lerp(a.r, b.r),
        g: lerp(a.g, b.g),
        b: lerp(a.b, b.b),
        a: lerp(a.a, b.a),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn quick_reversal_starts_at_the_current_position_and_settles() {
        let mut glide = Glide::settled(0);
        let start = Instant::now();
        assert_eq!(glide.advance(3, start, TRAVEL, false).position, 0.);
        let mid = start + Duration::from_millis(85);
        let before = glide.advance(3, mid, TRAVEL, false);
        assert!(before.position > 0. && before.position < 3.);
        let reversed = glide.advance(0, mid, TRAVEL, false);
        assert_eq!(before.position, reversed.position);
        assert!(reversed.direction < 0.);
        let end = glide.advance(0, mid + TRAVEL, TRAVEL, false);
        assert_eq!(end.position, 0.);
        assert!(glide.since.is_none());
    }

    #[::core::prelude::v1::test]
    fn refreshing_does_not_restart_the_transition_or_overshoot() {
        let now = Instant::now();
        let mut glide = Glide::settled(1);
        assert_eq!(glide.advance(1, now, TRAVEL, false).progress, 1.);
        let mut last = 1.;
        for ms in 0..=260 {
            let sample = glide.advance(6, now + Duration::from_millis(ms), TRAVEL, false);
            assert!((last..=6.).contains(&sample.position));
            last = sample.position;
        }
        assert_eq!(last, 6.);
        assert!(glide.since.is_none());
    }

    #[::core::prelude::v1::test]
    fn reduced_motion_cancels_even_an_in_flight_glide() {
        let now = Instant::now();
        let mut glide = Glide::settled(0);
        glide.advance(1, now, TRAVEL, false);
        let frame = glide.advance(1, now, TRAVEL, true);
        assert_eq!((frame.position, frame.progress), (1., 1.));
        assert!(glide.since.is_none());
        assert_eq!(glide.advance(0, now, TRAVEL, true).position, 0.);
        assert!(glide.since.is_none());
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
