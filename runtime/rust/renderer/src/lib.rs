mod assets;
mod compositor;
pub mod input;
mod paint;
mod scene;
pub mod scroll;
mod style;
mod text;

pub use assets::{ImageCache, asset_size, read_asset};
use compositor::Compositor;
use input::{ImeInput, InputCommand, InputEvent, InputState, KeyInput};
use scene::Scene;
use scroll::{ScrollState, Viewport};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Arc,
};
use tiny_skia::Pixmap;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Layout {
    pub tag: i32,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Layout {
    fn intersect(self, other: Self) -> Self {
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        Self {
            tag: self.tag,
            x,
            y,
            width: ((self.x + self.width).min(other.x + other.width) - x).max(0.),
            height: ((self.y + self.height).min(other.y + other.height) - y).max(0.),
        }
    }

    fn contains(self, x: f32, y: f32) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct InputMetrics {
    pub tag: i32,
    pub content: Layout,
    pub clip: Layout,
    pub scroll: [f32; 2],
    pub vertical_offset: f32,
    pub caret: Layout,
}

#[derive(Debug)]
struct Hit {
    rect: Layout,
    target: Option<i32>,
    scroll: Option<i32>,
    input: Option<i32>,
}

#[derive(Debug, Default)]
pub struct Frame {
    pub pixels: Vec<u32>,
    pub boxes: Vec<Layout>,
    pub images: Vec<(i32, u32, u32)>,
    pub scrolls: Vec<(i32, [f32; 2], [f32; 2])>,
    pub damage: Option<Layout>,
    hits: Vec<Hit>,
    inputs: HashMap<i32, InputMetrics>,
    width: u32,
    height: u32,
}

impl Frame {
    fn pick(&self, x: f32, y: f32) -> Option<&Hit> {
        self.hits.iter().rev().find(|h| h.rect.contains(x, y))
    }

    pub fn hit(&self, x: f32, y: f32) -> Option<i32> {
        self.pick(x, y)?.target
    }

    pub fn hit_input(&self, x: f32, y: f32) -> Option<i32> {
        self.pick(x, y)?.input
    }

    pub fn input_metrics(&self, tag: i32) -> Option<InputMetrics> {
        self.inputs.get(&tag).copied()
    }
}

struct Node<'a> {
    tag: i32,
    name: &'a str,
    props: &'a Value,
    source: &'a Value,
    children: Vec<Node<'a>>,
    image: Option<Arc<Pixmap>>,
}

#[derive(Default)]
struct Budget {
    tags: HashSet<i32>,
    bytes: usize,
}

impl Budget {
    fn parse<'a>(&mut self, tree: &'a Value, depth: usize) -> Result<Vec<Node<'a>>, String> {
        let nodes = tree.as_array().ok_or("Expected Fabric children array")?;
        if (!nodes.is_empty() && depth > 64) || nodes.len() + self.tags.len() > 8192 {
            return Err("Fabric tree exceeds limits".into());
        }
        let mut result = Vec::with_capacity(nodes.len());
        for v in nodes {
            let tag = v["tag"]
                .as_i64()
                .and_then(|v| i32::try_from(v).ok())
                .ok_or("Invalid Fabric tag")?;
            if !self.tags.insert(tag) {
                return Err(format!("Duplicate Fabric tag {tag}"));
            }
            let name = v["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("Missing Fabric component name")?;
            let props = &v["props"];
            if !props.is_object() && !props.is_null() {
                return Err(format!("Invalid props for tag {tag}"));
            }
            if name == "RCTRawText" {
                self.bytes += props["text"].as_str().ok_or("Invalid raw text")?.len();
                if self.bytes > 65536 {
                    return Err("Fabric text exceeds limit".into());
                }
            }
            result.push(Node {
                tag,
                name,
                props,
                source: v,
                children: self.parse(&v["children"], depth + 1)?,
                image: None,
            });
        }
        Ok(result)
    }
}

#[derive(Default)]
pub struct Renderer {
    scene: Scene,
    compositor: Compositor,
    scroll: ScrollState,
    input: InputState,
    pub images: ImageCache,
    frame: Frame,
}

impl Renderer {
    pub fn frame(&self) -> &Frame {
        &self.frame
    }

    pub fn commit(
        &mut self,
        tree: &Value,
        width: u32,
        height: u32,
        assets: Option<&Path>,
    ) -> Result<&Frame, String> {
        if width == 0
            || height == 0
            || width > 16384
            || height > 16384
            || u64::from(width) * u64::from(height) > 16_777_216
        {
            return Err("Invalid renderer dimensions".into());
        }
        if assets.is_some_and(|root| !root.is_absolute()) {
            return Err("Expected absolute assets directory".into());
        }
        let mut nodes = Budget::default().parse(tree, 1)?;
        let images = assets::load(&mut nodes, assets, &mut self.images);
        let mut next_input = self.input.clone();
        self.scene
            .update(&mut nodes, width, height, &mut next_input)?;
        self.input = next_input;
        self.scroll.sync(&self.scene.views);
        self.frame.images = images;
        self.compose()?;
        Ok(&self.frame)
    }

    fn compose(&mut self) -> Result<(), String> {
        self.compositor
            .compose(&self.scene, &self.scroll, &mut self.input, &mut self.frame)
    }

    fn finish_input_change(&mut self, dirty: Vec<i32>) -> Result<bool, String> {
        let mut any = false;
        for tag in dirty {
            any |= self.scene.refresh_input(tag, &self.input)?;
        }
        if any {
            self.compose()?;
        }
        Ok(any)
    }

    pub fn take_input_events(&mut self) -> Vec<InputEvent> {
        self.input.take_events()
    }

    pub fn focused_input(&self) -> Option<i32> {
        self.input.focused()
    }

    pub fn focused_input_secure(&self) -> bool {
        self.input
            .focused()
            .and_then(|tag| self.input.get(tag))
            .is_some_and(|entry| entry.config.secure)
    }

    pub fn ime_area(&self) -> Option<Layout> {
        let tag = self.input.ime_target()?;
        Some(self.frame.input_metrics(tag)?.caret)
    }

    pub fn input_edit_target(&self) -> Option<(i32, i32, usize, usize)> {
        let tag = self.focused_input()?;
        let entry = self.input.get(tag)?;
        let selection = entry.selection_range();
        (entry.config.editable && entry.preedit.is_empty()).then_some((
            tag,
            entry.event_count,
            selection.start,
            selection.end,
        ))
    }

    pub fn replace_selection(
        &mut self,
        insertion: &str,
    ) -> Result<(bool, Vec<InputEvent>), String> {
        let (dirty, events) = self.input.replace_selection(insertion);
        Ok((self.finish_input_change(dirty)?, events))
    }

    pub fn input_text(&self, tag: i32) -> Option<&str> {
        self.input.get(tag).map(|e| e.text.as_str())
    }

    pub fn input_preedit(&self, tag: i32) -> Option<&str> {
        self.input.get(tag).map(|e| e.preedit.as_str())
    }

    pub fn input_selection(&self, tag: i32) -> Option<(i32, i32)> {
        self.input.get(tag).map(|e| e.selection_utf16())
    }

    pub fn input_command(
        &mut self,
        tag: i32,
        command: InputCommand,
    ) -> Result<(bool, Vec<InputEvent>), String> {
        let (dirty, events) = self.input.command(tag, command);
        let changed = self.finish_input_change(dirty)?;
        Ok((changed, events))
    }

    pub fn ime_input(&mut self, input: ImeInput) -> Result<(bool, Vec<InputEvent>), String> {
        let (dirty, events) = self.input.ime(input);
        let changed = self.finish_input_change(dirty)?;
        Ok((changed, events))
    }

    pub fn key_input(&mut self, input: KeyInput) -> Result<(bool, Vec<InputEvent>), String> {
        let scene = &self.scene;
        let frame = &self.frame;
        let tab_order = scene.input_order.clone();
        let (dirty, events) = {
            let entries_snapshot = |tag: i32| {
                let layer = scene.layers.get(&tag)?;
                let para = layer.text.as_ref()?;
                let width = frame
                    .inputs
                    .get(&tag)
                    .map_or_else(|| layer.layout.content_box_width(), |m| m.content.width);
                Some((para, width))
            };
            self.input.key(
                input,
                &tab_order,
                |tag, entry, down, goal_x| {
                    let Some((para, width)) = entries_snapshot(tag) else {
                        return (0, goal_x);
                    };
                    let head = entry.display_model(true).caret_byte;
                    let (display_pos, next_goal) = para.vertical_move(head, down, goal_x, width);
                    (entry.display_byte_to_logical(display_pos), next_goal)
                },
                |tag, entry, to_end| {
                    let Some((para, width)) = entries_snapshot(tag) else {
                        return 0;
                    };
                    let head = entry.display_model(true).caret_byte;
                    let display_pos = para.visual_line_edge(head, to_end, width);
                    entry.display_byte_to_logical(display_pos)
                },
            )
        };
        let changed = self.finish_input_change(dirty)?;
        Ok((changed, events))
    }

    fn hit_input_byte(&self, tag: i32, x: f32, y: f32) -> usize {
        let Some(entry) = self.input.get(tag) else {
            return 0;
        };
        if entry.text.is_empty() && entry.preedit.is_empty() {
            return 0;
        }
        let Some(metrics) = self.frame.inputs.get(&tag) else {
            return entry.text.len();
        };
        let Some(para) = self.scene.layers.get(&tag).and_then(|l| l.text.as_ref()) else {
            return entry.text.len();
        };
        let local_x = x - metrics.content.x + metrics.scroll[0];
        let local_y = y - metrics.content.y - metrics.vertical_offset + metrics.scroll[1];
        let display_byte = para.hit_byte(local_x, local_y);
        entry.display_byte_to_logical(display_byte)
    }

    pub fn pointer_down_input(
        &mut self,
        x: f32,
        y: f32,
        shift: bool,
    ) -> Result<(bool, bool, Vec<InputEvent>), String> {
        if let Some(tag) = self.frame.hit_input(x, y) {
            let byte = self.hit_input_byte(tag, x, y);
            let (dirty, events) = self.input.set_caret_at_byte(tag, byte, shift);
            self.input.set_dragging(Some(tag));
            let changed = self.finish_input_change(dirty)?;
            return Ok((true, changed, events));
        }
        self.input.set_dragging(None);
        if self.input.focused().is_some() {
            let (dirty, events) = self.input.blur(None);
            let changed = self.finish_input_change(dirty)?;
            return Ok((false, changed, events));
        }
        Ok((false, false, Vec::new()))
    }

    pub fn pointer_drag_input(
        &mut self,
        x: f32,
        y: f32,
    ) -> Result<(bool, Vec<InputEvent>), String> {
        let Some(tag) = self.input.dragging() else {
            return Ok((false, Vec::new()));
        };
        if self.input.focused() != Some(tag) {
            self.input.set_dragging(None);
            return Ok((false, Vec::new()));
        }
        let byte = self.hit_input_byte(tag, x, y);
        let (dirty, events) = self.input.set_caret_at_byte(tag, byte, true);
        let changed = self.finish_input_change(dirty)?;
        Ok((changed, events))
    }

    pub fn pointer_up_input(&mut self) {
        self.input.set_dragging(None);
    }

    pub fn wheel(&mut self, x: f32, y: f32, delta: [f32; 2]) -> Result<bool, String> {
        let Some(hit) = self.frame.pick(x, y) else {
            return Ok(false);
        };
        if let Some(tag) = hit.input
            && delta[1].is_finite()
            && delta[1] != 0.0
            && let (Some(metrics), Some(para)) = (
                self.frame.inputs.get(&tag).copied(),
                self.scene.layers.get(&tag).and_then(|l| l.text.as_ref()),
            )
            && let Some(entry) = self.input.get_mut(tag)
            && entry.config.multiline
        {
            let max_y = (para.content_size()[1] - metrics.content.height).max(0.0);
            let next = (entry.scroll[1] + delta[1]).clamp(0.0, max_y);
            if next != entry.scroll[1] {
                entry.scroll[1] = next;
                entry.keep_caret_visible = false;
                self.compose()?;
                return Ok(true);
            }
        }
        let Some(tag) = hit.scroll else {
            return Ok(false);
        };
        if !self.scroll.wheel(tag, delta) {
            return Ok(false);
        }
        self.compose()?;
        Ok(true)
    }

    pub fn animate_scroll(&mut self, tag: i32, offset: Option<[f32; 2]>, now: std::time::Instant) {
        self.scroll.animate(tag, offset, now);
    }

    pub fn animating(&self) -> bool {
        self.scroll.animating()
    }

    pub fn advance(&mut self, now: std::time::Instant) -> Result<bool, String> {
        if !self.scroll.advance(now) {
            return Ok(false);
        }
        self.compose()?;
        Ok(true)
    }

    pub fn scroll_to(&mut self, tag: i32, offset: Option<[f32; 2]>) -> Result<bool, String> {
        let changed = match offset {
            Some(offset) => self.scroll.scroll_to(tag, offset),
            None => self.scroll.scroll_to_end(tag),
        };
        if changed {
            self.compose()?;
        }
        Ok(changed)
    }
}

pub fn render(tree: &Value, width: u32, height: u32) -> Result<Frame, String> {
    let mut renderer = Renderer::default();
    renderer.commit(tree, width, height, None)?;
    Ok(renderer.frame)
}

pub fn render_with_assets(
    tree: &Value,
    width: u32,
    height: u32,
    assets: &Path,
) -> Result<Frame, String> {
    let mut renderer = Renderer::default();
    renderer.commit(tree, width, height, Some(assets))?;
    Ok(renderer.frame)
}

#[cfg(test)]
mod tests;
