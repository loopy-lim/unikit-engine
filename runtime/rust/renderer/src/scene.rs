use crate::{
    Node, Viewport,
    input::{InputState, is_input_component},
    style,
    text::Paragraph,
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use taffy::prelude::*;
use tiny_skia::Pixmap;

pub(super) struct Layer {
    pub id: NodeId,
    pub layout: taffy::Layout,
    pub props: Arc<Value>,
    pub image: Option<Arc<Pixmap>>,
    pub children: Vec<i32>,
    pub generation: u64,
    pub scroll: bool,
    pub input: bool,
    pub text: Option<Arc<Paragraph>>,
    text_source: Option<Arc<Value>>,
}

pub(super) struct Scene {
    pub layout: TaffyTree<Arc<Paragraph>>,
    pub layers: HashMap<i32, Layer>,
    pub roots: Vec<i32>,
    pub views: Vec<Viewport>,
    pub input_order: Vec<i32>,
    pub size: [u32; 2],
    root: Option<NodeId>,
    generation: u64,
}

impl Default for Scene {
    fn default() -> Self {
        Self {
            layout: TaffyTree::with_capacity(0),
            root: None,
            layers: HashMap::new(),
            roots: Vec::new(),
            views: Vec::new(),
            input_order: Vec::new(),
            size: [0; 2],
            generation: 0,
        }
    }
}

fn tags(nodes: &[Node]) -> Vec<i32> {
    nodes.iter().map(|n| n.tag).collect()
}

fn collect_raw_text(children: &[Node], out: &mut String) {
    for child in children {
        if child.name == "RCTRawText" {
            if let Some(t) = child.props["text"].as_str() {
                out.push_str(t);
            }
        } else {
            collect_raw_text(&child.children, out);
        }
    }
}

fn build_input_paragraph(
    props: &Value,
    tag: i32,
    input: &InputState,
) -> Result<Option<Paragraph>, String> {
    let Some(entry) = input.get(tag) else {
        return Ok(None);
    };
    let display = entry.display_model(input.focused() == Some(tag));
    let color_override = display
        .is_placeholder
        .then_some(entry.config.placeholder_color);
    Ok(Some(Paragraph::new_input(
        props,
        &display.text,
        color_override,
        entry.config.multiline,
        entry.config.number_of_lines,
    )?))
}

impl Scene {
    fn set_children(&mut self, mut id: NodeId, children: &[NodeId]) -> Result<NodeId, String> {
        let hoisted = self.layout.hoisted_children(id).map_err(err)?;
        if !hoisted.is_empty() {
            let absolute = children.iter().copied().filter(|child| {
                self.layout
                    .style(*child)
                    .is_ok_and(|s| s.position == Position::Absolute)
            });
            if !hoisted.iter().copied().eq(absolute) {
                let style = self.layout.style(id).map_err(err)?.clone();
                self.layout.remove(id).map_err(err)?;
                id = self.layout.new_leaf(style).map_err(err)?;
            }
        }
        if self.layout.children(id).map_err(err)? != children {
            self.layout.set_children(id, children).map_err(err)?;
        }
        Ok(id)
    }

    fn reconcile(
        &mut self,
        nodes: &mut [Node],
        previous: &HashMap<i32, Layer>,
        input: &mut InputState,
        live_inputs: &mut HashSet<i32>,
        auto_focus: &mut Option<i32>,
    ) -> Result<Vec<NodeId>, String> {
        let mut ids = Vec::with_capacity(nodes.len());
        for node in nodes.iter_mut() {
            let paragraph = matches!(node.name, "RCTText" | "RCTVirtualText" | "RCTRawText");
            let is_input = is_input_component(node.name);
            let scroll = node.name == "RCTScrollView";
            let old = previous.get(&node.tag);
            let props = match old {
                Some(layer) if *layer.props == *node.props => Arc::clone(&layer.props),
                _ => Arc::new(node.props.clone()),
            };
            let id = if let Some(layer) = old {
                if !Arc::ptr_eq(&layer.props, &props) {
                    let style = style::style(&props);
                    if self.layout.style(layer.id).map_err(err)? != &style {
                        self.layout.set_style(layer.id, style).map_err(err)?;
                    }
                }
                layer.id
            } else {
                self.layout.new_leaf(style::style(&props)).map_err(err)?
            };
            let leaf_text = paragraph || is_input;
            let children = if leaf_text {
                Vec::new()
            } else {
                self.reconcile(&mut node.children, previous, input, live_inputs, auto_focus)?
            };
            let id = self.set_children(id, &children)?;

            let mut text_changed = false;
            let text_source = if is_input {
                live_inputs.insert(node.tag);
                let fallback = if old.is_none() && !node.children.is_empty() {
                    let mut raw = String::new();
                    collect_raw_text(&node.children, &mut raw);
                    (!raw.is_empty()).then_some(raw)
                } else {
                    None
                };
                let state_changed =
                    input.sync_layer(node.tag, node.name, &props, fallback, auto_focus);
                let props_changed = old.is_none_or(|l| !l.input || !Arc::ptr_eq(&l.props, &props));
                if state_changed || props_changed {
                    let para = build_input_paragraph(&props, node.tag, input)?;
                    self.layout
                        .set_node_context(id, para.map(Arc::new))
                        .map_err(err)?;
                    text_changed = true;
                }
                None
            } else {
                let prior_text = old.and_then(|l| l.text_source.as_ref());
                let changed = prior_text.map(Arc::as_ref) != paragraph.then_some(node.source)
                    || old.is_some_and(|l| l.input);
                if changed {
                    text_changed = true;
                    let text = paragraph.then(|| Paragraph::new(node)).transpose()?;
                    self.layout
                        .set_node_context(id, text.map(Arc::new))
                        .map_err(err)?;
                    paragraph.then(|| Arc::new(node.source.clone()))
                } else {
                    prior_text.cloned()
                }
            };

            let image_changed = match (old.and_then(|l| l.image.as_ref()), &node.image) {
                (None, None) => false,
                (Some(a), Some(b)) => !Arc::ptr_eq(a, b),
                _ => true,
            };
            let generation = match old {
                Some(layer)
                    if !text_changed
                        && !image_changed
                        && layer.scroll == scroll
                        && layer.input == is_input
                        && Arc::ptr_eq(&layer.props, &props) =>
                {
                    layer.generation
                }
                _ => self.generation,
            };
            self.layers.insert(
                node.tag,
                Layer {
                    id,
                    layout: taffy::Layout::default(),
                    props,
                    image: node.image.take(),
                    children: if leaf_text {
                        Vec::new()
                    } else {
                        tags(&node.children)
                    },
                    generation,
                    scroll,
                    input: is_input,
                    text: None,
                    text_source,
                },
            );
            ids.push(id);
        }
        nodes.sort_by_key(|n| n.props["zIndex"].as_i64().unwrap_or_default());
        Ok(ids)
    }

    pub fn update(
        &mut self,
        nodes: &mut [Node],
        width: u32,
        height: u32,
        input: &mut InputState,
    ) -> Result<(), String> {
        let mut next = Self {
            generation: self.generation + 1,
            size: [width, height],
            ..Self::default()
        };
        if let Some(root) = self.root.take() {
            std::mem::swap(&mut self.layout, &mut next.layout);
            next.root = Some(root);
            next.resolve(nodes, &self.layers, input)?;
        } else {
            next.resolve(nodes, &HashMap::new(), input)?;
        }
        *self = next;
        Ok(())
    }

    pub fn refresh_input(&mut self, tag: i32, input: &InputState) -> Result<bool, String> {
        let Some(layer) = self.layers.get_mut(&tag) else {
            return Ok(false);
        };
        if !layer.input {
            return Ok(false);
        }
        let Some(mut para) = build_input_paragraph(&layer.props, tag, input)? else {
            return Ok(false);
        };
        let width = layer.layout.content_box_width();
        para.prepare(width);
        let arc = Arc::new(para);
        self.layout
            .set_node_context(layer.id, Some(Arc::clone(&arc)))
            .map_err(err)?;
        self.generation += 1;
        layer.generation = self.generation;
        layer.text = Some(arc);
        Ok(true)
    }

    fn resolve(
        &mut self,
        nodes: &mut [Node],
        previous: &HashMap<i32, Layer>,
        input: &mut InputState,
    ) -> Result<(), String> {
        let mut live_inputs = HashSet::new();
        let mut auto_focus = None;
        let ids = self.reconcile(nodes, previous, input, &mut live_inputs, &mut auto_focus)?;
        let auto_dirty = input.finish_sync(&live_inputs, auto_focus);
        for tag in auto_dirty {
            if let Some(layer) = self.layers.get_mut(&tag)
                && layer.input
            {
                let para = build_input_paragraph(&layer.props, tag, input)?;
                self.layout
                    .set_node_context(layer.id, para.map(Arc::new))
                    .map_err(err)?;
                layer.generation = self.generation;
            }
        }
        for (tag, layer) in previous {
            if !self.layers.contains_key(tag) {
                self.layout.remove(layer.id).map_err(err)?;
            }
        }
        let [width, height] = self.size;
        let style = Style {
            flex_direction: FlexDirection::Column,
            size: Size {
                width: length(width as f32),
                height: length(height as f32),
            },
            ..Default::default()
        };
        let root = if let Some(id) = self.root {
            if self.layout.style(id).map_err(err)? != &style {
                self.layout.set_style(id, style).map_err(err)?;
            }
            self.set_children(id, &ids)?
        } else {
            self.layout.new_with_children(style, &ids).map_err(err)?
        };
        self.root = Some(root);
        self.roots = tags(nodes);
        self.layout
            .compute_layout_with_measure(root, Size::MAX_CONTENT, |inputs, _, text, style| {
                taffy::compute_leaf_layout(
                    inputs,
                    style,
                    |_, _| 0.,
                    |known, available| {
                        let max = known
                            .width
                            .or(available.width.into_option())
                            .unwrap_or(f32::INFINITY);
                        text.map_or(Size::ZERO, |p| Arc::make_mut(p).measure(max))
                    },
                )
            })
            .map_err(err)?;
        for i in 0..self.roots.len() {
            self.collect_views(self.roots[i], None)?;
        }
        Ok(())
    }

    fn collect_views(&mut self, tag: i32, mut parent: Option<i32>) -> Result<(), String> {
        let layer = self.layers.get_mut(&tag).ok_or("Missing layer")?;
        if layer.props["display"] == "none" {
            return Ok(());
        }
        let l = *self.layout.layout(layer.id).map_err(err)?;
        if [l.location.x, l.location.y, l.size.width, l.size.height]
            .iter()
            .any(|v| !v.is_finite() || v.abs() > 1e8)
        {
            return Err(format!("Invalid bounds for tag {tag}"));
        }
        layer.layout = l;
        if let Some(text) = self.layout.get_node_context_mut(layer.id) {
            let width = l.content_box_width();
            if !text.prepared_for(width) {
                Arc::make_mut(text).prepare(width);
            }
            layer.text = Some(Arc::clone(text));
        }
        let layer = &self.layers[&tag];
        if layer.input {
            self.input_order.push(tag);
        }
        if layer.scroll {
            let p = &layer.props;
            let size = [l.size.width, l.size.height];
            let mut content = size;
            for child in &layer.children {
                let c = self.layout.layout(self.layers[child].id).map_err(err)?;
                content[0] = content[0].max(c.location.x + c.size.width + l.padding.right);
                content[1] = content[1].max(c.location.y + c.size.height + l.padding.bottom);
            }
            let initial =
                ["x", "y"].map(|axis| style::number(&p["contentOffset"][axis]).unwrap_or_default());
            self.views.push(Viewport {
                tag,
                parent,
                content,
                size,
                initial,
                enabled: p["scrollEnabled"] != false,
            });
            parent = Some(tag);
        }
        for i in 0..layer.children.len() {
            self.collect_views(self.layers[&tag].children[i], parent)?;
        }
        Ok(())
    }
}

fn err(e: taffy::TaffyError) -> String {
    e.to_string()
}
