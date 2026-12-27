//! Smooth wheel scrolling for every scroll area in the window.
//!
//! A mouse wheel reports whole notches, which GPUI turns into one big jump. This layer
//! catches notch events before any scroll area sees them and replays the distance as a
//! short run of pixel events, one per frame, easing out. Trackpads and touch already
//! send pixel deltas and pass through untouched.

use std::{cell::RefCell, rc::Rc, time::Instant};

use super::design::{Metrics, PageLayout};
use gpui_kit::*;

/// How many lines one wheel notch scrolls; GPUI's own handler uses one line height per line.
const LINE_SCALE: f32 = 1.0;
/// Match the original wheel feel at 60 Hz. Integrate the remaining distance
/// over time so a 144 Hz display doesn't make scrolling 2.4 times faster.
fn wheel_fraction(seconds: f32) -> f32 {
    1. - 0.78_f32.powf(60. * seconds)
}

#[derive(Default)]
struct Glide {
    remaining: Point<Pixels>,
    last_tick: Option<Instant>,
    /// Where the glide's events land: the pointer, moved into the page column.
    anchor: Point<Pixels>,
}

thread_local! {
    // The layer is rebuilt with every render, and scrolling renders. Kept here, one glide
    // takes in every notch instead of a new one piling up per frame, and turning the wheel
    // around really drops what was left.
    static GLIDE: Rc<RefCell<Glide>> = Rc::default();
}

/// The x a wheel event should land at when it happened beside the page column,
/// or `None` when it is already over the column (or the window is narrow).
fn into_column(x: Pixels, layout: PageLayout) -> Option<Pixels> {
    // Don't redirect a gesture over the conversation into the page behind it.
    if x >= layout.sidebar_start || layout.left <= px(Metrics::PAGE_INSET) {
        return None;
    }
    // Aim one inset inside the scroll surface. Gestures already on a
    // control at the edge should keep their original hit target.
    let right = layout.page_width - layout.left;
    (x < layout.left || x > right).then(|| {
        let inset = px(Metrics::PAGE_INSET);
        x.clamp(layout.left + inset, right - inset)
    })
}

/// An invisible full-size layer that installs the wheel interceptor while painting.
/// Put it first in the root so its capture listener runs before any scroll area.
pub fn layer(reduce_motion: bool, layout: PageLayout) -> impl IntoElement {
    let glide = GLIDE.with(Rc::clone);
    canvas(
        |_, _, _| {},
        move |_, _, window, _| {
            // A click on empty space ends text editing, like in native apps. Every
            // focusable element under the pointer claims the click first (GPUI marks
            // it with `prevent_default`), and this listener, painted first, runs last.
            window.on_mouse_event(|event: &MouseDownEvent, phase, window, cx| {
                if phase == DispatchPhase::Bubble
                    && event.button == MouseButton::Left
                    && !window.default_prevented()
                {
                    window.blur(cx);
                }
            });
            autoscroll::listen(window);
            // Pages sit in a centred column. A wheel over the empty sides would hit no
            // scroll area, so it is replayed just inside the column instead.
            window.on_mouse_event(move |event: &ScrollEvent, phase, window, cx| {
                if phase != DispatchPhase::Capture {
                    return;
                }
                let Some(x) = into_column(event.position.x, layout) else {
                    return;
                };
                cx.stop_propagation();
                let mut moved = event.clone();
                moved.position.x = x;
                window.dispatch_event(PlatformInput::Scroll(moved), cx);
            });
            if reduce_motion {
                return;
            }
            let glide = glide.clone();
            window.on_mouse_event(move |event: &ScrollEvent, phase, window, cx| {
                if phase != DispatchPhase::Capture || event.source != ScrollSource::Pointer {
                    return;
                }
                let ScrollDelta::Lines(lines) = event.delta else {
                    return;
                };
                cx.stop_propagation();
                let line = window.line_height() * LINE_SCALE;
                let mut state = glide.borrow_mut();
                // A change of direction drops what is left of the previous glide.
                let flipped =
                    |a: Pixels, b: f32| a != Pixels::ZERO && (a > Pixels::ZERO) != (b > 0.);
                if flipped(state.remaining.y, lines.y) || flipped(state.remaining.x, lines.x) {
                    state.remaining = Point::default();
                }
                state.anchor = event.position;
                if let Some(x) = into_column(event.position.x, layout) {
                    state.anchor.x = x;
                }
                state.remaining.x += line * lines.x;
                state.remaining.y += line * lines.y;
                if state.last_tick.is_none() {
                    state.last_tick = Some(Instant::now());
                    drop(state);
                    step(glide.clone(), event.modifiers, window);
                }
            });
        },
    )
    .absolute()
    .size_0()
}

fn step(glide: Rc<RefCell<Glide>>, modifiers: Modifiers, window: &mut Window) {
    window.on_next_frame(move |window, cx| {
        let (delta, anchor, more) = {
            let mut state = glide.borrow_mut();
            let now = Instant::now();
            let Some(previous) = state.last_tick else {
                return;
            };
            let fraction = wheel_fraction(now.duration_since(previous).as_secs_f32());
            let take = |left: Pixels| {
                let delta = left * fraction;
                if (left - delta).abs() < px(0.5) {
                    left
                } else {
                    delta
                }
            };
            let delta = point(take(state.remaining.x), take(state.remaining.y));
            state.remaining -= delta;
            let more = state.remaining != Point::default();
            state.last_tick = more.then_some(now);
            let anchor = if state.anchor == Point::default() {
                window.mouse_position()
            } else {
                state.anchor
            };
            (delta, anchor, more)
        };
        if more {
            step(glide, modifiers, window);
        }
        if delta == Point::default() {
            return;
        }
        window.dispatch_event(
            PlatformInput::Scroll(ScrollEvent {
                position: anchor,
                delta: ScrollDelta::Pixels(delta),
                modifiers,
                touch_phase: TouchPhase::Moved,
                source: ScrollSource::Pointer,
            }),
            cx,
        );
    });
}

#[cfg(test)]
mod tests {
    use super::{PageLayout, into_column, px, wheel_fraction};

    #[test]
    fn page_gutters_scroll_the_page_but_never_capture_the_assistant() {
        let wide = PageLayout::new(px(1600.), 1.);
        assert_eq!(into_column(px(0.), wide), Some(px(168.)));
        assert_eq!(into_column(px(1247.), wide), Some(px(1080.)));
        assert_eq!(into_column(px(1248.), wide), None);
        assert_eq!(into_column(px(1599.), wide), None);
        let small = PageLayout::new(px(1080.), 1.);
        assert_eq!(into_column(px(1079.), small), None);
        assert_eq!(into_column(px(60.), small), None);
        assert_eq!(into_column(px(0.), small), Some(px(84.)));
    }

    #[test]
    fn same_distance_after_a_sixth_of_a_second_at_different_refresh_rates() {
        let expected = 0.78_f32.powi(10);
        for hz in [30, 60, 90, 120, 144, 240] {
            let remaining = (1. - wheel_fraction(1. / hz as f32)).powi(hz / 6);
            assert!((remaining - expected).abs() < 0.00001);
        }
        assert_eq!(wheel_fraction(0.), 0.);
        assert_eq!(wheel_fraction(10.), 1.);
    }
}

/// Soft fades at the top and bottom edge of a scrolling page, shown only where content
/// is actually hidden, like on Apple platforms: at the very top there is no top fade,
/// and it grows in over the first few pixels of scrolling. Painted every frame from the
/// scroll handle, so it follows the scroll position without re-rendering the view.
pub fn edge_fades(handle: ScrollHandle, color: Hsla, size: f32) -> impl IntoElement {
    canvas(
        |_, _, _| {},
        move |bounds, _, window, _| {
            let offset = handle.offset().y;
            let max = handle.max_offset().y;
            let ramp = px(size * 1.5);
            let top = (-offset / ramp).clamp(0., 1.);
            let bottom = ((max + offset) / ramp).clamp(0., 1.);
            let height = px(size).min(bounds.size.height / 2.);
            let mut paint = |amount: f32, origin: Point<Pixels>, angle: f32| {
                if amount > 0.01 {
                    window.paint_quad(fill(
                        Bounds::new(origin, Size::new(bounds.size.width, height)),
                        linear_gradient(
                            angle,
                            linear_color_stop(color.opacity(amount), 0.),
                            linear_color_stop(color.opacity(0.), 1.),
                        ),
                    ));
                }
            };
            paint(top, bounds.origin, 180.);
            paint(bottom, point(bounds.origin.x, bounds.bottom() - height), 0.);
        },
    )
    .absolute()
    .top_0()
    .left_0()
    .size_full()
}

/// Middle-click scrolling, as in browsers on Windows: click the wheel and move the
/// pointer away from where you clicked to scroll that way, faster the further you go.
/// Any click ends it; holding the wheel while moving ends it on release.
pub mod autoscroll {
    use std::{cell::Cell, time::Instant};

    use gpui_kit::*;

    /// Distance from the anchor that still counts as standing still.
    const DEAD_ZONE: f32 = 10.;
    /// Pixels per second for each pixel beyond the dead zone.
    const SPEED: f32 = 7.2;

    #[derive(Clone, Copy, Default)]
    struct State {
        active: bool,
        anchor: Point<Pixels>,
        /// Set once the pointer moved while the wheel was still held: release then stops.
        dragged: bool,
        held: bool,
        last_tick: Option<Instant>,
    }

    thread_local! {
        static STATE: Cell<State> = Cell::new(State::default());
    }

    pub(super) fn listen(window: &mut Window) {
        window.on_mouse_event(|event: &MouseDownEvent, phase, window, cx| {
            let mut state = STATE.get();
            if state.active {
                if phase == DispatchPhase::Capture {
                    state.active = false;
                    STATE.set(state);
                    window.refresh();
                    cx.stop_propagation();
                }
                return;
            }
            if phase == DispatchPhase::Bubble
                && event.button == MouseButton::Middle
                && !window.default_prevented()
            {
                STATE.set(State {
                    active: true,
                    anchor: event.position,
                    dragged: false,
                    held: true,
                    last_tick: Some(Instant::now()),
                });
                frame(window);
            }
        });
        window.on_mouse_event(|event: &MouseUpEvent, phase, window, _| {
            let mut state = STATE.get();
            if phase != DispatchPhase::Capture || event.button != MouseButton::Middle {
                return;
            }
            state.held = false;
            if state.dragged {
                state.active = false;
                window.refresh();
            }
            STATE.set(state);
        });
    }

    fn frame(window: &mut Window) {
        window.on_next_frame(|window, cx| {
            let mut state = STATE.get();
            if !state.active {
                return;
            }
            let now = Instant::now();
            let dt = state
                .last_tick
                .replace(now)
                .map_or(0., |last| now.duration_since(last).as_secs_f32().min(0.05));
            let offset = window.mouse_position().y - state.anchor.y;
            let distance = f32::from(offset.abs());
            if state.held && distance > DEAD_ZONE * 2. {
                state.dragged = true;
            }
            STATE.set(state);
            if distance > DEAD_ZONE {
                let speed = (distance - DEAD_ZONE) * SPEED * dt;
                let delta = if offset > Pixels::ZERO { -speed } else { speed };
                window.dispatch_event(
                    PlatformInput::Scroll(ScrollEvent {
                        position: state.anchor,
                        delta: ScrollDelta::Pixels(point(px(0.), px(delta))),
                        modifiers: Modifiers::default(),
                        touch_phase: TouchPhase::Moved,
                        source: ScrollSource::Pointer,
                    }),
                    cx,
                );
            }
            window.refresh();
            frame(window);
        });
    }

    /// The anchor marker, painted above everything while middle-click scrolling runs.
    /// Put it last in the root.
    pub fn marker(surface: Hsla, ink: Hsla) -> impl IntoElement {
        canvas(
            |_, _, _| {},
            move |_, _, window, _| {
                let state = STATE.get();
                if !state.active {
                    return;
                }
                let size = px(26.);
                let origin = state.anchor - point(size / 2., size / 2.);
                window.paint_quad(
                    gpui_kit::fill(Bounds::new(origin, Size::new(size, size)), surface)
                        .corner_radii(size / 2.)
                        .border_widths(px(1.))
                        .border_color(ink.opacity(0.35)),
                );
                let dot = px(6.);
                window.paint_quad(
                    gpui_kit::fill(
                        Bounds::new(
                            state.anchor - point(dot / 2., dot / 2.),
                            Size::new(dot, dot),
                        ),
                        ink,
                    )
                    .corner_radii(dot / 2.),
                );
            },
        )
        .absolute()
        .size_0()
    }
}
