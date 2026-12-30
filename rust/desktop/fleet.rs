mod view;

mod forms;

use std::sync::Arc;

use catalyst::App;
use gpui_kit::component::{
    Icon, IconName,
    input::{Input, InputEvent, InputState},
};
use gpui_kit::{prelude::*, *};
use serde_json::{Value, json};

use super::{
    Registry,
    commands::ServerAction,
    design::{Metrics, Palette, TypeRole, text},
    run,
};
use forms::{Editor, Operation};

const PAGE_SIZE: usize = 20;

fn search_field(input: &Entity<InputState>, label: &'static str, p: Palette) -> Input {
    TypeRole::RowTitle.style(
        Styled::h(Input::new(input), px(Metrics::NAV_HEIGHT))
            .aria_label(label)
            .prefix(Icon::new(IconName::Search).text_color(p.muted).size_4())
            .cleanable(true)
            .px_4()
            .rounded_full()
            .bg(p.inset)
            .border_color(p.inset),
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Sort {
    Added,
    Name,
    Status,
}

impl Sort {
    const ALL: [Self; 3] = [Self::Added, Self::Name, Self::Status];

    fn label(self) -> &'static str {
        match self {
            Self::Added => "Date added",
            Self::Name => "Name",
            Self::Status => "Status",
        }
    }
}

pub enum FleetEvent {
    Server(String, ServerAction),
    Refresh,
}

pub struct Fleet {
    app: Arc<App>,
    registry: Entity<Registry>,
    search: Entity<InputState>,
    scroll: ScrollHandle,
    page: usize,
    sort: Sort,
    picking_archive: bool,
    opening_folder: bool,
    feedback: Option<String>,
}

impl EventEmitter<FleetEvent> for Fleet {}

impl Fleet {
    pub fn new(
        app: Arc<App>,
        registry: Entity<Registry>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search servers…"));
        cx.subscribe(&search, |this, _, event, cx| {
            if matches!(event, InputEvent::Change) {
                this.show_page(0, cx);
            }
        })
        .detach();
        cx.observe(&registry, |_, _, cx| cx.notify()).detach();
        Self {
            app,
            registry,
            search,
            scroll: ScrollHandle::new(),
            page: 0,
            sort: Sort::Added,
            picking_archive: false,
            opening_folder: false,
            feedback: None,
        }
    }

    fn show_page(&mut self, page: usize, cx: &mut Context<Self>) {
        self.page = page;
        self.scroll.set_offset(Point::default());
        cx.notify();
    }

    pub fn begin_create(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.picking_archive {
            self.open_editor(Operation::Create(None), window, cx);
        }
    }

    pub fn create_for_proxy(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        if !self.picking_archive {
            self.open_editor(Operation::Create(Some(id)), window, cx);
        }
    }

    pub fn begin_import(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.picking_archive {
            return;
        }
        self.picking_archive = true;
        self.feedback = None;
        cx.notify();
        run(
            self.app.clone(),
            "openImportDialog",
            json!([]),
            window,
            cx,
            |this, result, window, cx| {
                this.picking_archive = false;
                match result {
                    Ok(data) => {
                        if let Some(path) = data
                            .as_str()
                            .or_else(|| data["filePath"].as_str())
                            .filter(|path| !path.is_empty())
                        {
                            this.open_editor(Operation::Import(path.to_owned()), window, cx);
                        }
                    }
                    Err(problem) => this.feedback = Some(problem),
                }
                cx.notify();
            },
        );
    }

    fn open_editor(&mut self, operation: Operation, window: &mut Window, cx: &mut Context<Self>) {
        self.feedback = None;
        let fleet = cx.weak_entity();
        Editor::open(self.app.clone(), operation, window, cx, move |cx| {
            let _ = fleet.update(cx, |this, cx| {
                this.feedback = None;
                cx.emit(FleetEvent::Refresh);
                cx.notify();
            });
        });
        cx.notify();
    }

    fn open_folder(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if self.opening_folder {
            return;
        }
        self.opening_folder = true;
        self.feedback = None;
        cx.notify();
        run(
            self.app.clone(),
            "openServerFolder",
            json!([id]),
            window,
            cx,
            |this, result, _, cx| {
                this.opening_folder = false;
                this.feedback = result.err();
                cx.notify();
            },
        );
    }
}
