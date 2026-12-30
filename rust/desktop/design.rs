use std::time::Duration;

use gpui_kit::{
    component::{
        ActiveTheme, Disableable, Icon, Theme, ThemeMode,
        button::{Button, ButtonCustomVariant, ButtonVariants},
    },
    prelude::FluentBuilder as _,
    *,
};
use serde_json::Value;

/// FamilyKit metrics in logical points, mapped directly to GPUI logical pixels.
pub struct Metrics;
impl Metrics {
    pub const PAGE_INSET: f32 = 24.;
    /// Every page and the toolbar share this column, so left edges line up everywhere.
    pub const FRAME: f32 = 960.;
    pub const CONTROL_HEIGHT: f32 = 40.;
    pub const ROW_PITCH: f32 = 62.;
    pub const SETTINGS_ROW_PITCH: f32 = 53.;
    pub const ICON_SIZE: f32 = 44.;
    pub const GRID_GUTTER: f32 = 16.;
    pub const HEADER_GAP: f32 = 22.;
    pub const TITLE_GAP: f32 = 12.;
    pub const FOCUS_CONTROL_INSET: f32 = 40.;
    pub const FIELD_RADIUS: f32 = 16.;
    pub const NAV_HEIGHT: f32 = 44.;
    pub const TRAY_RADIUS: f32 = 36.;
    pub const TRAY_OUTER_INSET: f32 = 16.;
    pub const TRAY_TEXT_INSET: f32 = 32.;
    pub const TRAY_ACTION_INSET: f32 = 24.;
    pub const AVATAR_SIZE: f32 = 36.;
    pub const CARD_RADIUS: f32 = 16.;
}

/// The toolbar and wheel handler need the same column as the page even
/// while the assistant is sliding in. A floating panel never shrinks the page.
#[derive(Clone, Copy)]
pub(super) struct PageLayout {
    pub overlay: bool,
    pub sidebar: Pixels,
    pub left: Pixels,
    pub right: Pixels,
    pub page_width: Pixels,
    pub sidebar_start: Pixels,
}

impl PageLayout {
    pub const SIDEBAR: f32 = 352.;

    pub fn new(width: Pixels, progress: f32) -> Self {
        let sidebar = px(Self::SIDEBAR * progress);
        let overlay = width < px(1090.);
        let sidebar_start = width - sidebar;
        let page_width = if overlay { width } else { sidebar_start };
        let inset = |available: Pixels| {
            ((available - px(Metrics::FRAME)) / 2.).max(px(Metrics::PAGE_INSET))
        };
        Self {
            overlay,
            sidebar,
            left: inset(page_width),
            right: inset(width),
            page_width,
            sidebar_start,
        }
    }
}

#[derive(Clone, Copy)]
pub enum TypeRole {
    Title,
    PageTitle,
    Stat,
    Headline,
    Button,
    Label,
    Body,
    RowTitle,
    Subhead,
    Footnote,
}

impl TypeRole {
    pub fn style<E: Styled>(self, element: E) -> E {
        let (size, weight) = match self {
            Self::Title => (26., FontWeight::SEMIBOLD),
            Self::PageTitle => (24., FontWeight::SEMIBOLD),
            Self::Stat => (22., FontWeight::SEMIBOLD),
            Self::Headline => (19., FontWeight::SEMIBOLD),
            Self::Button => (15., FontWeight::SEMIBOLD),
            Self::Label => (17., FontWeight::MEDIUM),
            Self::Body => (17., FontWeight::NORMAL),
            Self::RowTitle => (16., FontWeight::MEDIUM),
            Self::Subhead => (14., FontWeight::NORMAL),
            Self::Footnote => (13., FontWeight::NORMAL),
        };
        element
            .text_size(px(size))
            .font_weight(weight)
            .line_height(relative(1.25))
    }
}

pub fn typography(role: TypeRole) -> Div {
    role.style(div())
}

/// The exact Family primary geometry; the variant determines ink, accent, or destructive tone.
pub fn capsule(id: impl Into<ElementId>) -> Button {
    TypeRole::Button.style(
        Button::new(id)
            .h(px(Metrics::CONTROL_HEIGHT))
            .rounded_full()
            .px_4(),
    )
}

/// Keep unavailable actions legible against either theme.
pub fn action_enabled(button: Button, enabled: bool, p: Palette) -> Button {
    button.disabled(!enabled).when(!enabled, |button| {
        button
            .bg(p.control)
            .border_color(transparent_black())
            .text_color(p.muted)
    })
}

pub fn glyph(path: &'static str, color: Hsla, size: f32) -> Svg {
    svg()
        .path(path)
        .size(px(size))
        .flex_shrink_0()
        .text_color(color)
}

pub fn create_button(id: &'static str) -> Button {
    capsule(id)
        .primary()
        .icon(Icon::empty().path("icons/plus.svg"))
        .label("Create server")
}

pub fn import_button(id: &'static str) -> Button {
    capsule(id)
        .icon(Icon::empty().path("icons/upload.svg"))
        .label("Import ZIP")
        .tooltip("Import a Catalyst server export")
}

/// Keep power controls visually secondary to the main page action.
pub fn power_button(id: impl Into<ElementId>, name: &str, online: bool, cx: &App) -> Button {
    let p = Palette::of(cx);
    let (label, icon, tone) = if online {
        ("Stop", "icons/square.svg", p.danger)
    } else {
        ("Start", "icons/play.svg", p.accent)
    };
    let fill = if online {
        p.control
    } else {
        super::motion::mix(p.panel, tone, 0.12)
    };
    capsule(id)
        .custom(
            ButtonCustomVariant::new(cx)
                .color(fill)
                .hover(super::motion::mix(p.panel, tone, 0.23))
                .active(super::motion::mix(p.panel, tone, 0.30))
                .foreground(if online { p.text } else { p.accent_ink() }),
        )
        .bg(fill)
        .w(px(86.))
        .h(px(34.))
        .px_0()
        .icon(Icon::empty().path(icon).size(px(14.)))
        .label(label)
        .accessibility_label(format!("{label} {name}"))
}

#[derive(Clone, Copy)]
pub struct Palette {
    pub background: Hsla,
    pub panel: Hsla,
    pub raised: Hsla,
    pub inset: Hsla,
    pub hover: Hsla,
    pub selected: Hsla,
    pub border: Hsla,
    pub text: Hsla,
    pub muted: Hsla,
    pub accent: Hsla,
    pub on_accent: Hsla,
    pub positive: Hsla,
    pub warning: Hsla,
    pub danger: Hsla,
    pub tray: Hsla,
    pub control: Hsla,
    pub secondary: Hsla,
    pub tertiary: Hsla,
    pub track: Hsla,
    pub scrim: Hsla,
}

#[derive(Clone)]
pub(super) struct Appearance {
    pub increased_contrast: bool,
}
impl Global for Appearance {}

impl Palette {
    /// Small labels on a tinted surface need more contrast than icons.
    fn accent_ink(self) -> Hsla {
        super::motion::mix(self.accent, self.text, 0.30)
    }

    pub fn of(cx: &App) -> Self {
        Self::new(
            cx.theme().is_dark(),
            cx.try_global::<Appearance>()
                .is_some_and(|appearance| appearance.increased_contrast),
        )
    }
    fn new(dark: bool, contrast: bool) -> Self {
        let color = |light: u32, night: u32| Hsla::from(rgb(if dark { night } else { light }));
        let panel = color(0xf4f4f7, 0x242429);
        Self {
            background: color(0xfdfdfd, 0x18181b),
            panel,
            raised: color(0xffffff, 0x404048),
            inset: panel,
            // Neutral hover and pressed surfaces leave the accent for actions.
            hover: color(0xe9e9ee, 0x35353c),
            selected: color(0xe0e0e6, 0x3d3d45),
            border: if contrast {
                color(0xacadb7, 0x696976)
            } else {
                color(0xe4e4ea, 0x35353d)
            },
            text: color(0x19191f, 0xf6f6fa),
            muted: if contrast {
                color(0x40404a, 0xdcdce4)
            } else {
                color(0x5d5e6a, 0xb9b9c5)
            },
            // Rosé, taken from the app icon.
            accent: color(0xbb345f, 0xff8cb0),
            on_accent: color(0xffffff, 0x27131d),
            positive: color(0x187346, 0x65d89c),
            warning: color(0x875505, 0xf5c664),
            danger: color(0xbd2542, 0xff8397),
            tray: color(0xfdfdfd, 0x232327),
            control: color(0xe8e8ef, 0x383841),
            secondary: color(0xebedf0, 0x313136),
            tertiary: if contrast {
                color(0x494954, 0xcacada)
            } else {
                color(0x686874, 0xaaaab7)
            },
            track: color(0xd7d7d7, 0x3c3c42),
            scrim: color(0, 0).opacity(if dark { 0.6 } else { 0.3 }),
        }
    }
}

pub fn set_theme(mode: &str, window: Option<&mut Window>, cx: &mut App) {
    match mode {
        "dark" => Theme::change(ThemeMode::Dark, window, cx),
        "light" => Theme::change(ThemeMode::Light, window, cx),
        _ => Theme::sync_system_appearance(window, cx),
    }
    let p = Palette::of(cx);
    Theme::update(cx, |theme| {
        theme.radius = px(Metrics::FIELD_RADIUS);
        theme.radius_lg = px(Metrics::TRAY_RADIUS);
        theme.font_family = "SN Pro".into();
        theme.font_size = px(16.);
        theme.shadow = false;
        theme.motion.duration_fast = Duration::from_millis(220);
        theme.motion.duration_normal = Duration::from_millis(250);
        theme.motion.duration_slow = Duration::from_millis(350);
        theme.motion.distance_short = rems(0.65);
        let c = &mut theme.colors;
        c.background = p.background;
        c.foreground = p.text;
        c.border = p.border;
        c.secondary = p.secondary;
        c.secondary_foreground = p.text;
        c.muted = p.panel;
        c.muted_foreground = p.muted;
        c.accent = p.hover;
        c.accent_foreground = p.text;
        c.primary = p.accent;
        c.primary_foreground = p.on_accent;
        c.button_primary = p.accent;
        c.button_primary_foreground = p.on_accent;
        c.button_primary_hover = super::motion::mix(p.accent, p.text, 0.10);
        c.button_primary_active = super::motion::mix(p.accent, p.text, 0.20);
        c.button = p.secondary;
        c.button_foreground = p.text;
        c.button_hover = p.control;
        c.button_active = p.selected;
        c.button_secondary = p.secondary;
        c.button_secondary_foreground = p.text;
        c.button_secondary_hover = p.control;
        c.button_secondary_active = p.selected;
        c.button_danger = p.danger;
        c.button_danger_foreground = p.on_accent;
        c.button_danger_hover = super::motion::mix(p.danger, p.text, 0.10);
        c.button_danger_active = super::motion::mix(p.danger, p.text, 0.20);
        c.danger = p.danger;
        c.danger_foreground = p.on_accent;
        c.popover = p.tray;
        c.popover_foreground = p.text;
        c.overlay = p.scrim;
        c.input = p.inset;
        c.caret = p.accent;
        c.ring = p.accent;
        c.selection = p.accent.opacity(0.32);
        c.scrollbar_thumb = p.track;
        c.scrollbar_thumb_hover = p.muted;
    });
}

pub fn row() -> Div {
    div().flex().items_center()
}
pub fn column() -> Div {
    div().flex().flex_col()
}

pub fn section(title: impl Into<SharedString>, cx: &App) -> Div {
    typography(TypeRole::Label)
        .text_color(Palette::of(cx).text)
        .child(title.into())
}
pub fn error(message: impl Into<SharedString>, cx: &App) -> Div {
    typography(TypeRole::Subhead)
        .text_color(Palette::of(cx).danger)
        .child(message.into())
}
/// Short feedback within a form. Give wrapped text the remaining width and
/// keep the leading dot on the first baseline.
pub fn notice(message: impl Into<SharedString>, color: Hsla, cx: &App) -> Div {
    row()
        .items_start()
        .gap(px(9.))
        .px_3()
        .py_2()
        .rounded(px(11.))
        .bg(color.opacity(0.08))
        .child(
            div()
                .mt(px(6.))
                .size(px(6.))
                .flex_shrink_0()
                .rounded_full()
                .bg(color),
        )
        .child(
            typography(TypeRole::Subhead)
                .flex_1()
                .min_w_0()
                .text_color(Palette::of(cx).text)
                .child(message.into()),
        )
}
pub fn scroll(id: impl Into<ElementId>) -> Stateful<Div> {
    column().id(id).flex_1().min_h_0().overflow_y_scroll()
}
/// Wraps a scroll area so its content fades out at the top and bottom edge instead of
/// being cut off. The wrapper takes the flexible space the scroll area used to take.
pub fn faded(area: Stateful<Div>, handle: &ScrollHandle, cx: &App) -> Div {
    column()
        .relative()
        .flex_1()
        .min_h_0()
        .min_w_0()
        .child(area.track_scroll(handle))
        .child(super::smooth::edge_fades(
            handle.clone(),
            Palette::of(cx).background,
            22.,
        ))
}

/// A scroll handle that lives as long as the element keyed by `key` keeps rendering,
/// for scroll areas whose view doesn't otherwise need to hold one.
pub fn scroll_handle(
    key: impl Into<SharedString>,
    window: &mut Window,
    cx: &mut App,
) -> ScrollHandle {
    let key: SharedString = key.into();
    window
        .use_keyed_state(SharedString::from(format!("{key}-scroll")), cx, |_, _| {
            ScrollHandle::new()
        })
        .read(cx)
        .clone()
}

pub fn field(label: impl Into<SharedString>, input: impl IntoElement, cx: &App) -> Div {
    column()
        .gap_1()
        .child(
            typography(TypeRole::Subhead)
                .text_color(Palette::of(cx).muted)
                .child(label.into()),
        )
        .child(input)
}
pub fn text<'v>(value: &'v Value, key: &str) -> &'v str {
    value[key].as_str().unwrap_or_default()
}

/// Services store UTC. Show the same local time in the console, files and backups.
pub fn timestamp(stamp: &str, format: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(stamp).map_or_else(
        |_| stamp.to_owned(),
        |value| {
            value
                .with_timezone(&chrono::Local)
                .format(format)
                .to_string()
        },
    )
}

/// Configured Java heap sizes are in MB, not bytes or measured RSS.
pub fn ram(mb: u64) -> String {
    if mb < 1024 {
        format!("{mb} MB")
    } else if mb.is_multiple_of(1024) {
        format!("{} GB", mb / 1024)
    } else {
        format!("{:.1} GB", mb as f64 / 1024.)
    }
}

pub fn player_count(record: &Value) -> Option<u64> {
    text(record, "players")
        .split('/')
        .next()?
        .trim()
        .parse()
        .ok()
}

/// Only game servers have a meaningful player limit. Velocity reports a
/// separate connection count and its configured maximum is a display hint.
pub fn players_label(record: &Value) -> Option<String> {
    if text(record, "status") != "Online" {
        return None;
    }
    let count = player_count(record)?;
    if text(record, "framework") == "Velocity" {
        // The registry can't distinguish an unmeasured proxy from one with no connections.
        return (count > 0).then(|| format!("{count} connected"));
    }
    let limit = text(record, "players")
        .split_once('/')
        .and_then(|(_, max)| max.trim().parse::<u64>().ok())
        .filter(|&max| max > 0);
    Some(match limit {
        Some(max) => format!("{count} / {max} players"),
        None if count == 1 => "1 player".into(),
        None => format!("{count} players"),
    })
}

pub fn can_start(status: &str) -> bool {
    matches!(status, "Offline" | "Idle" | "Crashed" | "Failed")
}
pub fn size(bytes: u64) -> String {
    let mut value = bytes as f64;
    for unit in ["B", "KB", "MB", "GB", "TB"] {
        if unit == "TB" || value < 1024. {
            return if unit == "B" {
                format!("{bytes} B")
            } else {
                format!("{value:.1} {unit}")
            };
        }
        value /= 1024.;
    }
    unreachable!()
}
/// Server status as a tinted pill: calmer than a loose dot and label next to a title.
pub fn status_pill(label: &str, cx: &App) -> Div {
    let p = Palette::of(cx);
    let (label, color) = match label {
        "Online" => ("Online", p.positive),
        "Crashed" | "Failed" => (label, p.danger),
        "Starting" | "Stopping" | "Restarting" => (label, p.warning),
        _ => ("Offline", p.muted),
    };
    TypeRole::Footnote
        .style(row())
        .font_weight(FontWeight::SEMIBOLD)
        .gap(px(6.))
        .h(px(22.))
        .px(px(9.))
        .rounded_full()
        .flex_shrink_0()
        .bg(color.opacity(0.10))
        .text_color(p.text)
        .child(div().size(px(6.)).rounded_full().bg(color))
        .child(label.to_owned())
}

/// A titled group of rows on one panel, divided by hairlines: the layout every settings
/// page uses so related controls read as one block.
pub fn group(title: impl Into<SharedString>, rows: Vec<AnyElement>, cx: &App) -> Div {
    let p = Palette::of(cx);
    let count = rows.len();
    column()
        .gap(px(8.))
        .child(
            typography(TypeRole::Footnote)
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(p.muted)
                .pl(px(4.))
                .child(title.into()),
        )
        .child(
            column()
                .rounded(px(16.))
                .bg(p.panel)
                .overflow_hidden()
                .children(rows.into_iter().enumerate().map(move |(index, row)| {
                    div()
                        .when(index > 0 && index < count, |el| {
                            el.border_t_1().border_color(p.border)
                        })
                        .child(row)
                })),
        )
}

/// One row inside a [`group`]: a label with an optional hint on the left, a control on
/// the right, vertically centred.
pub fn list_row(
    label: impl Into<SharedString>,
    hint: Option<SharedString>,
    control: impl IntoElement,
    cx: &App,
) -> AnyElement {
    let p = Palette::of(cx);
    row()
        .justify_between()
        .gap_4()
        .min_h(px(60.))
        .px(px(18.))
        .py(px(10.))
        .child(
            column()
                .gap(px(2.))
                .flex_1()
                .min_w(px(120.))
                .child(typography(TypeRole::RowTitle).child(label.into()))
                .children(hint.map(|hint| {
                    typography(TypeRole::Footnote)
                        .text_color(p.muted)
                        .truncate()
                        .child(hint)
                })),
        )
        .child(row().flex_shrink_0().justify_end().gap_2().child(control))
        .into_any_element()
}

/// A destructive action that is easy to hit and clearly lights up under the pointer.
pub fn danger_capsule(id: impl Into<ElementId>, cx: &App) -> Button {
    let p = Palette::of(cx);
    capsule(id).custom(
        ButtonCustomVariant::new(cx)
            .color(p.danger.opacity(0.14))
            .hover(p.danger.opacity(0.30))
            .active(p.danger.opacity(0.42))
            .foreground(p.danger),
    )
}

/// A quiet pill button for secondary actions inside rows.
pub fn soft_capsule(id: impl Into<ElementId>, cx: &App) -> Button {
    let p = Palette::of(cx);
    capsule(id).custom(
        ButtonCustomVariant::new(cx)
            .color(p.control)
            .hover(p.secondary)
            .active(p.track)
            .foreground(p.text),
    )
}

/// Whether server addresses are masked on screen, for streaming or screen sharing.
#[derive(Clone, Copy, Default)]
pub struct Privacy(pub bool);

impl Global for Privacy {}

pub fn addresses_hidden(cx: &App) -> bool {
    cx.try_global::<Privacy>().is_some_and(|privacy| privacy.0)
}

/// "192.168.1.20:25565" → "•••.•••.•.••:25565": the port stays readable.
pub fn mask_address(address: &str) -> String {
    let (host, port) = address.rsplit_once(':').unwrap_or((address, ""));
    let masked: String = host
        .chars()
        .map(|c| if c == '.' { '.' } else { '•' })
        .collect();
    if port.is_empty() {
        masked
    } else {
        format!("{masked}:{port}")
    }
}

/// A player's face from their Minecraft skin. Bedrock players (Floodgate names) and
/// names that aren't valid Java accounts get one of the default skins, picked by name
/// so the same player always looks the same.
pub fn player_head(name: &str, size: f32) -> Img {
    let java = (3..=16).contains(&name.len())
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_');
    let account = if java {
        name.to_owned()
    } else {
        let sum = name
            .bytes()
            .fold(0u32, |sum, byte| sum.wrapping_add(u32::from(byte)));
        ["MHF_Steve", "MHF_Alex"][(sum % 2) as usize].to_owned()
    };
    let radius = px(size * 0.2);
    img(super::catalog::remote_image(format!(
        "https://mc-heads.net/avatar/{account}/64"
    )))
    .size(px(size))
    .flex_shrink_0()
    .rounded(radius)
    // Offline or unknown: a quiet square instead of an empty gap.
    .with_fallback(move || {
        div()
            .size(px(size))
            .rounded(radius)
            .bg(hsla(0., 0., 0.5, 0.18))
            .into_any_element()
    })
}

/// Use the same block for a missing custom icon as for an unset one.
pub fn server_icon(record: &Value, size: f32, _cx: &App) -> AnyElement {
    let radius = px(size * 0.28);
    let id = text(record, "id");
    let key = if id.is_empty() {
        text(record, "name")
    } else {
        id
    };
    if let Some(path) = record["iconPath"].as_str().filter(|path| !path.is_empty()) {
        let key = key.to_owned();
        return img(std::path::PathBuf::from(path))
            .size(px(size))
            .flex_shrink_0()
            .rounded(radius)
            .with_fallback(move || super::block_icon::block(&key, size).into_any_element())
            .into_any_element();
    }
    super::block_icon::block(key, size).into_any_element()
}

#[cfg(test)]
mod tests {
    use super::{Hsla, PageLayout, Palette, Rgba, px};

    #[test]
    fn summary_and_lists_handle_missing_capacity_and_proxy_counts() {
        use super::players_label;
        use serde_json::json;
        let mut server = json!({"status":"Offline","framework":"Paper","players":"12 / 50"});
        assert_eq!(players_label(&server), None);
        server["status"] = "Online".into();
        assert_eq!(players_label(&server).as_deref(), Some("12 / 50 players"));
        server["players"] = "1/0".into();
        assert_eq!(players_label(&server).as_deref(), Some("1 player"));
        server["framework"] = "Velocity".into();
        assert_eq!(players_label(&server).as_deref(), Some("1 connected"));
        server["players"] = "0/100".into();
        assert_eq!(players_label(&server), None);
        server["players"] = "—".into();
        assert_eq!(players_label(&server), None);
    }

    #[test]
    fn start_controls_agree_on_terminal_and_transitional_states() {
        for status in ["Offline", "Idle", "Failed", "Crashed"] {
            assert!(super::can_start(status));
        }
        for status in ["Online", "Starting", "Stopping", "Restarting", ""] {
            assert!(!super::can_start(status));
        }
    }

    #[test]
    fn header_tracks_the_page_while_the_assistant_button_stays_put() {
        for (window, progress, left, right) in [
            (820., 1., 24., 24.),
            (1170., 0., 105., 105.),
            (1170., 0.25, 61., 105.),
            (1170., 1., 24., 105.),
            (1600., 1., 144., 320.),
        ] {
            let frame = PageLayout::new(px(window), progress);
            assert_eq!(frame.left, px(left));
            assert_eq!(frame.right, px(right));
        }
    }

    fn luminance(color: Hsla) -> f32 {
        let c = Rgba::from(color);
        let linear = |v: f32| {
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b)
    }

    #[test]
    fn small_text_and_primary_labels_stay_legible_in_both_themes() {
        let check = |fg, bg| {
            let (a, b) = (luminance(fg), luminance(bg));
            let ratio = (a.max(b) + 0.05) / (a.min(b) + 0.05);
            assert!(ratio >= 4.5, "{fg:?} on {bg:?} has contrast {ratio}");
        };
        for dark in [false, true] {
            for contrast in [false, true] {
                let p = Palette::new(dark, contrast);
                for surface in [p.background, p.panel, p.tray] {
                    for color in [
                        p.text, p.muted, p.tertiary, p.positive, p.danger, p.warning, p.accent,
                    ] {
                        check(color, surface);
                    }
                }
                check(p.on_accent, p.accent);
                check(p.on_accent, p.danger);
                check(p.text, p.raised);
                for tint in [0.12, 0.23, 0.30] {
                    check(
                        p.accent_ink(),
                        crate::desktop::motion::mix(p.panel, p.accent, tint),
                    );
                    check(p.text, crate::desktop::motion::mix(p.panel, p.danger, tint));
                }
            }
        }
    }
}
