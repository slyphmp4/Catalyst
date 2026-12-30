mod charts;
mod data;
mod views;

use std::{
    cmp::Reverse,
    sync::Arc,
    time::{Duration, Instant},
};

use catalyst::App as CatalystApp;
use chrono::Utc;
use gpui_kit::component::{
    IndexPath,
    button::ButtonVariants as _,
    input::{InputEvent, InputState},
    select::{SelectEvent, SelectItem, SelectState},
};
use gpui_kit::{prelude::FluentBuilder as _, *};
use serde_json::{Value, json};

use self::data::{Snapshot, parse_time};
use super::{
    design::{Metrics, Palette, TypeRole, capsule, column, faded, row, scroll, text, typography},
    segmented::segmented,
    service::run_map,
};

const INTERVAL: Duration = Duration::from_secs(30);

/// Shared with the overview. Build an immutable trace only on a fresh
/// measurement so hovering and console updates only clone the Arc.
#[derive(Default)]
pub(super) struct LiveHistory([data::Series; 3]);

impl LiveHistory {
    pub fn push(&mut self, stats: &Value) {
        let now = Utc::now();
        let values = [
            stats["playerCount"]
                .as_f64()
                .filter(|_| stats["playersKnown"] != false),
            stats["processMemoryMB"]
                .as_f64()
                .or_else(|| stats["memoryUsedMB"].as_f64()),
            stats["tps"].as_f64(),
        ];
        for (series, value) in self.0.iter_mut().zip(values) {
            if let Some(value) = value.filter(|n| n.is_finite()) {
                let mut next = Vec::with_capacity((series.len() + 1).min(60));
                next.extend_from_slice(&series[series.len().saturating_sub(59)..]);
                next.push(data::Sample { at: now, value });
                *series = next.into();
            } else {
                *series = Arc::default();
            }
        }
    }

    pub fn chart(&self, index: usize, color: Hsla) -> Option<AnyElement> {
        let samples = self.0.get(index)?;
        (samples.len() >= 2).then(|| charts::sparkline(samples, color).into_any_element())
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;
    #[::core::prelude::v1::test]
    fn overview_limits_history_and_breaks_lines_for_missing_samples() {
        let mut h = LiveHistory::default();
        for n in 0..80 {
            h.push(&json!({"playerCount":n, "processMemoryMB":1240,"memoryUsedMB":80,"tps":20.0}));
        }
        assert_eq!(h.0[0].len(), 60);
        assert_eq!(h.0[0][0].value, 20.0);
        assert_eq!(h.0[1][0].value, 1240.0);
        h.push(&json!({"playersKnown":false,"playerCount":0, "memoryUsedMB":90}));
        assert!(h.0[0].is_empty() && h.0[2].is_empty());
        assert_eq!(h.0[1].last().unwrap().value, 90.0);
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Pane {
    #[default]
    Overview,
    Players,
    Sessions,
    Events,
    Performance,
}

impl Pane {
    const ALL: [Self; 5] = [
        Self::Overview,
        Self::Players,
        Self::Sessions,
        Self::Events,
        Self::Performance,
    ];

    fn title(self) -> &'static str {
        match self {
            Self::Overview => "Overview",
            Self::Players => "Players",
            Self::Sessions => "Sessions",
            Self::Events => "Events",
            Self::Performance => "Performance",
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum PlayerSort {
    #[default]
    Playtime,
    Recent,
    Joins,
    Name,
}

impl SelectItem for PlayerSort {
    type Value = Self;

    fn title(&self) -> SharedString {
        match self {
            Self::Playtime => "Playtime",
            Self::Recent => "Last Join",
            Self::Joins => "Joins",
            Self::Name => "Name",
        }
        .into()
    }

    fn value(&self) -> &Self::Value {
        self
    }
}

#[derive(Default)]
enum ReadStatus {
    #[default]
    Unchecked,
    Available,
    Missing,
    Failed(String),
}

pub struct Analytics {
    app: Arc<CatalystApp>,
    id: String,
    online: bool,
    enabled: bool,
    supported: bool,
    snapshot: Option<Snapshot>,
    revision: Option<String>,
    read_status: ReadStatus,
    busy: bool,
    last_request: Option<Instant>,
    wake: Option<Task<()>>,
    pane: Pane,
    memory_mb: bool,
    query: Entity<InputState>,
    sort_control: Entity<SelectState<Vec<PlayerSort>>>,
    sort: PlayerSort,
    online_only: bool,
    filtered: Vec<usize>,
    selected_player: Option<SharedString>,
    distribution_open: [bool; 4],
    pane_scrolls: [ScrollHandle; 5],
    player_scroll: ScrollHandle,
    list_scroll: UniformListScrollHandle,
    _subscriptions: [Subscription; 2],
}

impl Analytics {
    pub fn new(
        app: Arc<CatalystApp>,
        server: &Value,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search…"));
        let sort_control = cx.new(|cx| {
            SelectState::new(
                vec![
                    PlayerSort::Playtime,
                    PlayerSort::Recent,
                    PlayerSort::Joins,
                    PlayerSort::Name,
                ],
                Some(IndexPath::default()),
                window,
                cx,
            )
        });
        let subscriptions = [
            cx.subscribe(&query, |this, _, event, cx| {
                if matches!(event, InputEvent::Change) {
                    this.filter_players(cx);
                    cx.notify();
                }
            }),
            cx.subscribe(&sort_control, |this, _, event, cx| {
                if let SelectEvent::Confirm(Some(sort)) = event {
                    this.sort = *sort;
                    this.filter_players(cx);
                    cx.notify();
                }
            }),
        ];
        Self {
            app,
            id: text(server, "id").to_owned(),
            online: text(server, "status").eq_ignore_ascii_case("online"),
            enabled: server["analyticsEnabled"].as_bool() != Some(false),
            supported: supports_analytics(server),
            snapshot: None,
            revision: None,
            read_status: ReadStatus::Unchecked,
            busy: false,
            last_request: None,
            wake: None,
            pane: Pane::default(),
            memory_mb: false,
            query,
            sort_control,
            sort: PlayerSort::default(),
            online_only: false,
            filtered: Vec::new(),
            selected_player: None,
            distribution_open: [false; 4],
            pane_scrolls: std::array::from_fn(|_| ScrollHandle::new()),
            player_scroll: ScrollHandle::new(),
            list_scroll: UniformListScrollHandle::new(),
            _subscriptions: subscriptions,
        }
    }

    pub fn set_server(&mut self, server: &Value, cx: &mut Context<Self>) {
        let online = text(server, "status").eq_ignore_ascii_case("online");
        let enabled = server["analyticsEnabled"].as_bool() != Some(false);
        let supported = supports_analytics(server);
        if (online, enabled, supported) == (self.online, self.enabled, self.supported) {
            return;
        }
        if online && enabled && supported && !(self.online && self.enabled && self.supported) {
            self.last_request = None;
        }
        if !(online && enabled && supported) {
            self.wake = None;
        }
        self.online = online;
        self.enabled = enabled;
        self.supported = supported;
        cx.notify();
    }

    fn poll(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let Some(last) = self.last_request else {
            self.refresh(window, cx);
            return;
        };
        if !(self.online && self.enabled && self.supported) {
            return;
        }
        let remaining = INTERVAL.saturating_sub(last.elapsed());
        if remaining.is_zero() {
            self.refresh(window, cx);
        } else if self.wake.is_none() {
            // Wake the view, not the backend. Only a mounted render starts another read.
            let timer = cx.background_executor().timer(remaining);
            self.wake = Some(cx.spawn(async move |entity, cx| {
                timer.await;
                let _ = entity.update(cx, |this, cx| {
                    this.wake = None;
                    cx.notify();
                });
            }));
        }
    }

    fn refresh(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.wake = None;
        self.busy = true;
        self.last_request = Some(Instant::now());
        run_map(
            self.app.clone(),
            "getAnalyticsData",
            json!([self.id, self.revision]),
            window,
            cx,
            |mut response| {
                if response["unchanged"] == true {
                    return Ok(None);
                }
                if !response["data"]["overview"].is_object() {
                    return Err("The analytics file is missing its overview.".into());
                }
                let data = response["data"].take();
                let last = parse_time(text(&data, "lastUpdated"));
                Ok(Some((
                    response["revision"].as_str().map(str::to_owned),
                    Snapshot::new(data, last),
                )))
            },
            |this, result, _, cx| {
                this.busy = false;
                this.read_status = match result {
                    Ok(None) => ReadStatus::Available,
                    Ok(Some((revision, snapshot))) => {
                        this.revision = revision;
                        this.snapshot = Some(snapshot);
                        this.filter_players(cx);
                        ReadStatus::Available
                    }
                    Err(error) if error == "no-data" => ReadStatus::Missing,
                    Err(error) => ReadStatus::Failed(error),
                };
                true
            },
        );
    }

    fn filter_players(&mut self, cx: &App) {
        self.filtered.clear();
        let Some(snapshot) = &self.snapshot else {
            return;
        };
        let query = self.query.read(cx).value().trim().to_ascii_lowercase();
        let source = if self.sort == PlayerSort::Recent {
            &snapshot.by_last_join
        } else {
            &snapshot.by_playtime
        };
        self.filtered
            .extend(source.iter().copied().filter(|&index| {
                let player = &snapshot.players[index];
                (!self.online_only || player.online())
                    && (query.is_empty() || player.search_name.contains(&query))
            }));
        match self.sort {
            PlayerSort::Joins => self
                .filtered
                .sort_by_key(|&index| Reverse(snapshot.players[index].data["joinCount"].as_u64())),
            PlayerSort::Name => self.filtered.sort_by(|&a, &b| {
                snapshot.players[a]
                    .search_name
                    .cmp(&snapshot.players[b].search_name)
            }),
            PlayerSort::Recent | PlayerSort::Playtime => {}
        }
    }

    fn current_scroll(&self) -> &ScrollHandle {
        if self.pane == Pane::Players && self.selected_player.is_some() {
            &self.player_scroll
        } else {
            &self.pane_scrolls[self.pane as usize]
        }
    }
}

impl Render for Analytics {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.poll(window, cx);
        let p = Palette::of(cx);
        let refresh = capsule("analytics-refresh")
            .icon(gpui_kit::component::Icon::new(
                gpui_kit::component::IconName::RefreshCw,
            ))
            .accessibility_label("Refresh analytics")
            .tooltip("Refresh analytics")
            .loading(self.busy)
            .on_click(cx.listener(|this, _, window, cx| {
                this.refresh(window, cx);
                cx.notify();
            }));
        let mut page = column()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .gap_3()
            .text_color(p.text);
        // Keep the explanation and its action together even while reading
        // the first sample. A short loading state should not move the button.
        let Some(snapshot) = &self.snapshot else {
            let (title, detail) = match &self.read_status {
                ReadStatus::Failed(message) => ("Couldn't read analytics", message.as_str()),
                ReadStatus::Missing if !self.supported => (
                    "Not supported",
                    "Analytics works with Paper, Purpur and Cardboard servers.",
                ),
                ReadStatus::Missing if !self.enabled => {
                    ("Analytics is off", "Turn it on in the server's settings.")
                }
                ReadStatus::Missing if self.online => (
                    "Waiting for the first sample",
                    "Analytics will refresh automatically.",
                ),
                ReadStatus::Missing => ("No data yet", "Start the server to collect activity."),
                _ => ("Analytics", "Loading…"),
            };
            return page.child(
                row()
                    .gap_4()
                    .p_4()
                    .rounded(px(Metrics::CARD_RADIUS))
                    .bg(p.panel)
                    .child(
                        svg()
                            .path("icons/chart-no-axes-column.svg")
                            .size(px(24.))
                            .flex_shrink_0()
                            .text_color(p.muted),
                    )
                    .child(
                        column()
                            .flex_1()
                            .min_w_0()
                            .gap_1()
                            .child(
                                typography(TypeRole::Label)
                                    .when(matches!(self.read_status, ReadStatus::Failed(_)), |el| {
                                        el.text_color(p.danger)
                                    })
                                    .child(title),
                            )
                            .child(
                                typography(TypeRole::Subhead)
                                    .text_color(p.muted)
                                    .child(detail.to_owned()),
                            ),
                    )
                    .child(refresh.label("Refresh")),
            );
        };
        let last = snapshot.last_sample;
        let live = self.online
            && self.enabled
            && self.supported
            && matches!(self.read_status, ReadStatus::Available)
            && last.is_some_and(|last| {
                Utc::now()
                    .signed_duration_since(last)
                    .num_seconds()
                    .unsigned_abs()
                    < 120
            });
        let (status, tone) = match &self.read_status {
            ReadStatus::Failed(_) => ("Refresh failed", p.danger),
            _ if live => ("Live", p.positive),
            _ if !self.online => ("Offline", p.muted),
            _ if !self.supported => ("Unsupported", p.muted),
            _ if !self.enabled => ("Analytics off", p.muted),
            _ => ("Last sample", p.warning),
        };
        let updated = last.map_or_else(
            || status.to_owned(),
            |last| {
                let last = last.with_timezone(&chrono::Local);
                let format = if last.date_naive() == chrono::Local::now().date_naive() {
                    "%H:%M"
                } else {
                    "%b %e, %H:%M"
                };
                format!("{status} · {}", last.format(format))
            },
        );
        let indicator = row()
            .gap_2()
            .min_w_0()
            .child(div().size(px(7.)).flex_shrink_0().rounded_full().bg(tone))
            .child(
                typography(TypeRole::Footnote)
                    .text_color(p.muted)
                    .min_w_0()
                    .truncate()
                    .child(updated),
            )
            .child(refresh.ghost().size(px(36.)).p_0());
        let target = cx.weak_entity();
        let (tabs, frame) = segmented(
            "analytics-tabs",
            &Pane::ALL.map(Pane::title),
            self.pane as usize,
            100.,
            move |index, _, cx| {
                let _ = target.update(cx, |this, cx| {
                    let current = this.pane as usize;
                    if index != current {
                        this.pane = Pane::ALL[index];
                        if this.pane != Pane::Players {
                            this.selected_player = None;
                        }
                        cx.notify();
                    }
                });
            },
            window,
            cx,
        );
        let pane = self.pane(snapshot, live, window, cx);
        let detail = super::motion::selection(
            "player-detail",
            usize::from(self.selected_player.is_some()),
            window,
            cx,
        );
        let pane = if frame.progress < 1. { frame } else { detail }.panel(pane);
        let handle = self.current_scroll().clone();
        page = page.child(
            row()
                .gap_2()
                .flex_shrink_0()
                .justify_between()
                .child(tabs)
                .child(indicator),
        );
        if let ReadStatus::Failed(message) = &self.read_status {
            page = page.child(
                scroll("analytics-error")
                    .flex_none()
                    .max_h(px(68.))
                    .child(super::design::error(message.clone(), cx)),
            );
        }
        page.child(faded(
            scroll("analytics-content")
                .gap(px(Metrics::GRID_GUTTER))
                .pt(px(4.))
                .pb(px(Metrics::PAGE_INSET))
                .child(pane),
            &handle,
            cx,
        ))
    }
}

fn supports_analytics(server: &Value) -> bool {
    let framework = text(server, "framework");
    framework.eq_ignore_ascii_case("paper")
        || framework.eq_ignore_ascii_case("purpur")
        || framework.eq_ignore_ascii_case("cardboard")
}

/// Keep an explicit choice, including a server with only historical data.
/// Otherwise prefer a running server that can actually collect samples.
pub(super) fn initial_server<'a>(records: &'a [Value], current: Option<&str>) -> Option<&'a Value> {
    records.iter().min_by_key(|record| {
        let supported = supports_analytics(record);
        (
            Some(text(record, "id")) != current,
            !supported,
            supported && record["analyticsEnabled"] == false,
            text(record, "status") != "Online",
        )
    })
}

#[cfg(test)]
mod selection_tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn analytics_prefers_an_enabled_server_and_recovers_after_deletion() {
        let records = [
            json!({"id":"proxy", "framework":"Velocity", "status":"Online"}),
            json!({"id":"off", "framework":"Paper", "status":"Online", "analyticsEnabled":false}),
            json!({"id":"old", "framework":"Purpur", "status":"Offline"}),
            json!({"id":"live", "framework":"Cardboard", "status":"Online", "analyticsEnabled":true}),
        ];
        assert_eq!(initial_server(&records, None), Some(&records[3]));
        assert_eq!(initial_server(&records, Some("off")), Some(&records[1]));
        assert_eq!(
            initial_server(&records[..3], Some("live")),
            Some(&records[2])
        );
        assert_eq!(initial_server(&records[..1], None), Some(&records[0]));
        assert!(initial_server(&[], Some("old")).is_none());
    }
}
