use crate::style::{color, number};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

pub const MAX_INPUT_BYTES: usize = 1_048_576;
const DEFAULT_PLACEHOLDER_COLOR: u32 = 0xff8e8e93;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Modifiers {
    pub shift: bool,
    pub control: bool,
    pub alt: bool,
    pub super_key: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Key {
    Enter,
    Backspace,
    Delete,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    ArrowDown,
    Home,
    End,
    Tab,
    Escape,
    Character(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyInput {
    pub key: Key,
    pub text: Option<String>,
    pub modifiers: Modifiers,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ImeInput {
    Enabled,
    Preedit {
        text: String,
        cursor: Option<(usize, usize)>,
    },
    Commit(String),
    Disabled,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InputCommand {
    Focus,
    Blur,
    SetTextAndSelection {
        event_count: i32,
        text: Option<String>,
        start: Option<i32>,
        end: Option<i32>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InputEventKind {
    Focus,
    Blur,
    Change,
    SelectionChange,
    SubmitEditing,
    EndEditing,
    KeyPress(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InputEvent {
    pub tag: i32,
    pub kind: InputEventKind,
    pub text: String,
    pub event_count: i32,
    pub selection: (i32, i32),
}

impl InputEvent {
    pub fn name(&self) -> &'static str {
        match self.kind {
            InputEventKind::Focus => "topFocus",
            InputEventKind::Blur => "topBlur",
            InputEventKind::Change => "topChange",
            InputEventKind::SelectionChange => "topSelectionChange",
            InputEventKind::SubmitEditing => "topSubmitEditing",
            InputEventKind::EndEditing => "topEndEditing",
            InputEventKind::KeyPress(_) => "topKeyPress",
        }
    }

    pub fn to_ipc_json(&self) -> Value {
        let payload = match &self.kind {
            InputEventKind::KeyPress(key) => json!({
                "target": self.tag,
                "key": key,
                "eventCount": self.event_count,
            }),
            _ => json!({
                "target": self.tag,
                "text": self.text,
                "eventCount": self.event_count,
                "selection": {
                    "start": self.selection.0,
                    "end": self.selection.1,
                },
            }),
        };
        json!({
            "type": "input",
            "tag": self.tag,
            "name": self.name(),
            "payload": payload,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubmitBehavior {
    BlurAndSubmit,
    Submit,
    Newline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerticalAlign {
    Top,
    Center,
    Bottom,
}

#[derive(Clone, Debug, PartialEq)]
pub struct InputConfig {
    pub multiline: bool,
    pub secure: bool,
    pub editable: bool,
    pub caret_hidden: bool,
    pub max_length: Option<usize>,
    pub submit_behavior: SubmitBehavior,
    pub placeholder: String,
    pub placeholder_color: u32,
    pub selection_color: Option<u32>,
    pub cursor_color: Option<u32>,
    pub text_align_vertical: VerticalAlign,
    pub number_of_lines: usize,
    pub auto_focus: bool,
}

impl InputConfig {
    pub fn from_node(name: &str, props: &Value) -> Self {
        let multiline = match name {
            "RCTMultilineTextInputView" => true,
            "RCTSinglelineTextInputView" => false,
            _ => props["multiline"] == true,
        };
        let submit_behavior = match props["submitBehavior"].as_str() {
            Some("blurAndSubmit") => SubmitBehavior::BlurAndSubmit,
            Some("submit") => SubmitBehavior::Submit,
            Some("newline") => {
                if multiline {
                    SubmitBehavior::Newline
                } else {
                    SubmitBehavior::BlurAndSubmit
                }
            }
            _ => {
                if multiline {
                    if props["blurOnSubmit"] == true {
                        SubmitBehavior::BlurAndSubmit
                    } else {
                        SubmitBehavior::Newline
                    }
                } else if props["blurOnSubmit"] == false {
                    SubmitBehavior::Submit
                } else {
                    SubmitBehavior::BlurAndSubmit
                }
            }
        };
        let text_align_vertical = match props["textAlignVertical"].as_str() {
            Some("top") => VerticalAlign::Top,
            Some("center") => VerticalAlign::Center,
            Some("bottom") => VerticalAlign::Bottom,
            _ => {
                if multiline {
                    VerticalAlign::Top
                } else {
                    VerticalAlign::Center
                }
            }
        };
        let max_length = props["maxLength"]
            .as_i64()
            .filter(|&n| n >= 0)
            .map(|n| n as usize);
        let number_of_lines = props["numberOfLines"]
            .as_i64()
            .filter(|&n| n >= 1)
            .map_or(1, |n| (n as usize).min(256));
        Self {
            multiline,
            secure: props["secureTextEntry"] == true,
            editable: props["editable"] != false,
            caret_hidden: props["caretHidden"] == true,
            max_length,
            submit_behavior,
            placeholder: props["placeholder"].as_str().unwrap_or_default().to_owned(),
            placeholder_color: color(&props["placeholderTextColor"])
                .unwrap_or(DEFAULT_PLACEHOLDER_COLOR),
            selection_color: color(&props["selectionColor"]),
            cursor_color: color(&props["cursorColor"]),
            text_align_vertical,
            number_of_lines,
            auto_focus: props["autoFocus"] == true,
        }
    }
}

pub fn is_input_component(name: &str) -> bool {
    matches!(
        name,
        "RCTSinglelineTextInputView" | "RCTMultilineTextInputView" | "AndroidTextInput"
    )
}

#[derive(Clone, Debug)]
pub struct DisplayModel {
    pub text: String,
    pub is_placeholder: bool,
    pub preedit_range: Option<Range<usize>>,
    pub selection_range: Option<Range<usize>>,
    pub caret_byte: usize,
    pub show_caret: bool,
}

#[derive(Clone, Debug)]
pub struct InputEntry {
    pub config: InputConfig,
    pub text: String,
    pub event_count: i32,
    pub anchor: usize,
    pub head: usize,
    pub preedit: String,
    pub preedit_cursor: Option<(usize, usize)>,
    pub scroll: [f32; 2],
    pub goal_x: Option<f32>,
    pub keep_caret_visible: bool,
    last_prop_text: Option<String>,
    last_prop_selection: Option<(i32, i32)>,
}

impl InputEntry {
    fn new(config: InputConfig, props: &Value, fallback_text: Option<String>) -> Self {
        let prop_text = extract_prop_text(props);
        let initial_raw = prop_text
            .clone()
            .or_else(|| props["defaultValue"].as_str().map(str::to_owned))
            .or(fallback_text)
            .unwrap_or_default();
        let text = normalize_text(&initial_raw, config.multiline);
        let event_count = props["mostRecentEventCount"]
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .unwrap_or(0);
        let prop_sel = extract_prop_selection(props);
        let (anchor, head) = match prop_sel {
            Some((s, e)) => (
                utf16_to_byte(&text, s.max(0) as usize),
                utf16_to_byte(&text, e.max(s).max(0) as usize),
            ),
            None => (text.len(), text.len()),
        };
        Self {
            config,
            text,
            event_count,
            anchor,
            head,
            preedit: String::new(),
            preedit_cursor: None,
            scroll: [0.0, 0.0],
            goal_x: None,
            keep_caret_visible: true,
            last_prop_text: prop_text,
            last_prop_selection: prop_sel,
        }
    }

    pub fn selection_range(&self) -> Range<usize> {
        let start = floor_char_boundary(&self.text, self.anchor.min(self.head));
        let end = floor_char_boundary(&self.text, self.anchor.max(self.head));
        start..end
    }

    pub fn selection_utf16(&self) -> (i32, i32) {
        let range = self.selection_range();
        let start = byte_to_utf16(&self.text, range.start);
        let end = start + self.text[range].encode_utf16().count() as i32;
        (start, end)
    }

    pub fn clear_preedit(&mut self) {
        self.preedit.clear();
        self.preedit_cursor = None;
    }

    pub fn display_model(&self, focused: bool) -> DisplayModel {
        if self.text.is_empty() && self.preedit.is_empty() {
            return DisplayModel {
                text: self.config.placeholder.clone(),
                is_placeholder: true,
                preedit_range: None,
                selection_range: None,
                caret_byte: 0,
                show_caret: focused && !self.config.caret_hidden,
            };
        }
        let sel = self.selection_range();
        if self.config.secure {
            let masked: String = self
                .text
                .chars()
                .map(|c| if c == '\n' { '\n' } else { '•' })
                .collect();
            let start = logical_to_masked_byte(&self.text, sel.start);
            let end = logical_to_masked_byte(&self.text, sel.end);
            let caret = logical_to_masked_byte(&self.text, self.head);
            return DisplayModel {
                text: masked,
                is_placeholder: false,
                preedit_range: None,
                selection_range: (focused && start < end).then_some(start..end),
                caret_byte: caret,
                show_caret: focused && !self.config.caret_hidden,
            };
        }
        if !self.preedit.is_empty() {
            let mut combined =
                String::with_capacity(self.text.len() - (sel.end - sel.start) + self.preedit.len());
            combined.push_str(&self.text[..sel.start]);
            combined.push_str(&self.preedit);
            combined.push_str(&self.text[sel.end..]);
            let preedit_start = sel.start;
            let preedit_end = sel.start + self.preedit.len();
            let caret_offset = self
                .preedit_cursor
                .map(|(_, e)| floor_char_boundary(&self.preedit, e))
                .unwrap_or(self.preedit.len());
            return DisplayModel {
                text: combined,
                is_placeholder: false,
                preedit_range: Some(preedit_start..preedit_end),
                selection_range: None,
                caret_byte: preedit_start + caret_offset,
                show_caret: focused && !self.config.caret_hidden,
            };
        }
        DisplayModel {
            text: self.text.clone(),
            is_placeholder: false,
            preedit_range: None,
            selection_range: (focused && sel.start < sel.end).then_some(sel),
            caret_byte: floor_char_boundary(&self.text, self.head),
            show_caret: focused && !self.config.caret_hidden,
        }
    }

    pub fn display_byte_to_logical(&self, display_byte: usize) -> usize {
        if self.text.is_empty() && self.preedit.is_empty() {
            return 0;
        }
        if self.config.secure {
            return masked_to_logical_byte(&self.text, display_byte);
        }
        if !self.preedit.is_empty() {
            return display_byte;
        }
        floor_char_boundary(&self.text, display_byte)
    }

    fn event(&self, tag: i32, kind: InputEventKind) -> InputEvent {
        InputEvent {
            tag,
            kind,
            text: self.text.clone(),
            event_count: self.event_count,
            selection: self.selection_utf16(),
        }
    }

    fn replace_range(&mut self, range: Range<usize>, insertion: &str) -> bool {
        let normalized = normalize_text(insertion, self.config.multiline);
        let filtered: String = normalized
            .chars()
            .filter(|&c| match c {
                '\n' => self.config.multiline,
                '\u{2028}' | '\u{2029}' => false,
                _ => !c.is_control(),
            })
            .collect();
        let start = floor_char_boundary(&self.text, range.start);
        let end = floor_char_boundary(&self.text, range.end);
        let start = start.min(end);

        let inserted = if let Some(limit) = self.config.max_length {
            let current_units = self.text.encode_utf16().count();
            let removed_units = self.text[start..end].encode_utf16().count();
            let base_units = current_units.saturating_sub(removed_units);
            let remaining = limit.saturating_sub(base_units);
            truncate_utf16(&filtered, remaining)
        } else {
            filtered.as_str()
        };

        if self.text.len() - (end - start) + inserted.len() > MAX_INPUT_BYTES {
            return false;
        }
        if start == end && inserted.is_empty() {
            return false;
        }
        if &self.text[start..end] == inserted && self.preedit.is_empty() {
            return false;
        }

        self.text.replace_range(start..end, inserted);
        let next = start + inserted.len();
        self.anchor = next;
        self.head = next;
        self.goal_x = None;
        self.keep_caret_visible = true;
        self.clear_preedit();
        true
    }

    fn set_text_from_host(&mut self, value: &str, preserve_tail: bool) -> bool {
        let normalized = normalize_text(value, self.config.multiline);
        let normalized = if normalized.len() > MAX_INPUT_BYTES {
            &normalized[..floor_char_boundary(&normalized, MAX_INPUT_BYTES)]
        } else {
            normalized.as_str()
        };
        if self.text == normalized && self.preedit.is_empty() {
            return false;
        }
        let was_at_end = self.anchor == self.text.len() && self.head == self.text.len();
        self.text = normalized.to_owned();
        self.clear_preedit();
        self.goal_x = None;
        self.keep_caret_visible = true;
        if preserve_tail && was_at_end {
            self.anchor = self.text.len();
            self.head = self.text.len();
        } else {
            self.anchor = floor_char_boundary(&self.text, self.anchor.min(self.text.len()));
            self.head = floor_char_boundary(&self.text, self.head.min(self.text.len()));
        }
        true
    }

    fn set_selection_utf16(&mut self, start: i32, end: i32) -> bool {
        let s = utf16_to_byte(&self.text, start.max(0) as usize);
        let e = utf16_to_byte(&self.text, end.max(start).max(0) as usize);
        let changed = self.anchor != s || self.head != e || !self.preedit.is_empty();
        self.anchor = s;
        self.head = e;
        self.goal_x = None;
        self.keep_caret_visible = true;
        self.clear_preedit();
        changed
    }
}

#[derive(Clone, Default)]
pub struct InputState {
    entries: HashMap<i32, InputEntry>,
    focused: Option<i32>,
    dragging: Option<i32>,
    pending_events: Vec<InputEvent>,
}

impl InputState {
    pub fn focused(&self) -> Option<i32> {
        self.focused
    }

    pub fn dragging(&self) -> Option<i32> {
        self.dragging
    }

    pub fn set_dragging(&mut self, tag: Option<i32>) {
        self.dragging = tag;
    }

    pub fn get(&self, tag: i32) -> Option<&InputEntry> {
        self.entries.get(&tag)
    }

    pub fn get_mut(&mut self, tag: i32) -> Option<&mut InputEntry> {
        self.entries.get_mut(&tag)
    }

    pub fn take_events(&mut self) -> Vec<InputEvent> {
        std::mem::take(&mut self.pending_events)
    }

    pub fn ime_target(&self) -> Option<i32> {
        let tag = self.focused?;
        let entry = self.entries.get(&tag)?;
        (entry.config.editable && !entry.config.secure).then_some(tag)
    }

    pub fn sync_layer(
        &mut self,
        tag: i32,
        name: &str,
        props: &Value,
        fallback_text: Option<String>,
        auto_focus_candidate: &mut Option<i32>,
    ) -> bool {
        let config = InputConfig::from_node(name, props);
        if let Some(entry) = self.entries.get_mut(&tag) {
            let mut changed = entry.config != config;
            entry.config = config;
            let prop_text = extract_prop_text(props);
            let event_count = props["mostRecentEventCount"]
                .as_i64()
                .and_then(|n| i32::try_from(n).ok());
            let fresh = event_count.is_none_or(|c| c >= entry.event_count);
            if prop_text != entry.last_prop_text {
                if fresh && let Some(ref next_text) = prop_text {
                    changed |= entry.set_text_from_host(next_text, true);
                }
                entry.last_prop_text = prop_text;
            }
            let prop_sel = extract_prop_selection(props);
            if prop_sel != entry.last_prop_selection {
                if fresh && let Some((s, e)) = prop_sel {
                    changed |= entry.set_selection_utf16(s, e);
                }
                entry.last_prop_selection = prop_sel;
            }
            if self.focused == Some(tag) && (!entry.config.editable || props["display"] == "none") {
                let events = self.blur_internal(tag, true);
                self.pending_events.extend(events);
                changed = true;
            }
            changed
        } else {
            let auto_focus = config.auto_focus && config.editable && props["display"] != "none";
            let entry = InputEntry::new(config, props, fallback_text);
            self.entries.insert(tag, entry);
            if auto_focus && auto_focus_candidate.is_none() {
                *auto_focus_candidate = Some(tag);
            }
            true
        }
    }

    pub fn finish_sync(
        &mut self,
        live_tags: &std::collections::HashSet<i32>,
        auto_focus: Option<i32>,
    ) -> Vec<i32> {
        let mut dirty = Vec::new();
        self.entries.retain(|tag, _| live_tags.contains(tag));
        if let Some(tag) = self.focused
            && !self.entries.contains_key(&tag)
        {
            self.focused = None;
            if self.dragging == Some(tag) {
                self.dragging = None;
            }
        }
        if let Some(tag) = self.dragging
            && !self.entries.contains_key(&tag)
        {
            self.dragging = None;
        }
        if self.focused.is_none()
            && let Some(tag) = auto_focus
            && let Some((changed_tags, events)) = self.focus(tag)
        {
            dirty.extend(changed_tags);
            self.pending_events.extend(events);
        }
        dirty
    }

    fn commit_preedit_internal(&mut self, tag: i32, events: &mut Vec<InputEvent>) -> bool {
        let Some(entry) = self.entries.get_mut(&tag) else {
            return false;
        };
        if entry.preedit.is_empty() {
            return false;
        }
        let pending = std::mem::take(&mut entry.preedit);
        entry.preedit_cursor = None;
        let range = entry.selection_range();
        if entry.replace_range(range, &pending) {
            entry.event_count = entry.event_count.saturating_add(1);
            events.push(entry.event(tag, InputEventKind::Change));
            events.push(entry.event(tag, InputEventKind::SelectionChange));
            return true;
        }
        true
    }

    fn blur_internal(&mut self, tag: i32, emit_events: bool) -> Vec<InputEvent> {
        let mut events = Vec::new();
        if self.focused != Some(tag) {
            return events;
        }
        if emit_events {
            self.commit_preedit_internal(tag, &mut events);
        } else if let Some(entry) = self.entries.get_mut(&tag) {
            entry.clear_preedit();
        }
        self.focused = None;
        if self.dragging == Some(tag) {
            self.dragging = None;
        }
        if emit_events && let Some(entry) = self.entries.get(&tag) {
            events.push(entry.event(tag, InputEventKind::EndEditing));
            events.push(entry.event(tag, InputEventKind::Blur));
        }
        events
    }

    pub fn focus(&mut self, tag: i32) -> Option<(Vec<i32>, Vec<InputEvent>)> {
        let editable = self.entries.get(&tag)?.config.editable;
        if !editable {
            return None;
        }
        if self.focused == Some(tag) {
            return Some((Vec::new(), Vec::new()));
        }
        let mut dirty = Vec::new();
        let mut events = Vec::new();
        if let Some(prev) = self.focused {
            dirty.push(prev);
            events.extend(self.blur_internal(prev, true));
        }
        self.focused = Some(tag);
        dirty.push(tag);
        if let Some(entry) = self.entries.get_mut(&tag) {
            entry.keep_caret_visible = true;
            events.push(entry.event(tag, InputEventKind::Focus));
        }
        Some((dirty, events))
    }

    pub fn blur(&mut self, tag: Option<i32>) -> (Vec<i32>, Vec<InputEvent>) {
        let Some(current) = self.focused else {
            return (Vec::new(), Vec::new());
        };
        if tag.is_some_and(|t| t != current) {
            return (Vec::new(), Vec::new());
        }
        let events = self.blur_internal(current, true);
        (vec![current], events)
    }

    pub fn command(&mut self, tag: i32, command: InputCommand) -> (Vec<i32>, Vec<InputEvent>) {
        match command {
            InputCommand::Focus => self.focus(tag).unwrap_or_default(),
            InputCommand::Blur => self.blur(Some(tag)),
            InputCommand::SetTextAndSelection {
                event_count,
                text,
                start,
                end,
            } => {
                let Some(entry) = self.entries.get_mut(&tag) else {
                    return (Vec::new(), Vec::new());
                };
                if entry.event_count != event_count {
                    return (Vec::new(), Vec::new());
                }
                let mut changed = false;
                if let Some(value) = text {
                    changed |= entry.set_text_from_host(&value, true);
                }
                if let Some(s) = start
                    && s >= 0
                {
                    let e = end.unwrap_or(s).max(s);
                    changed |= entry.set_selection_utf16(s, e);
                }
                if changed {
                    (vec![tag], Vec::new())
                } else {
                    (Vec::new(), Vec::new())
                }
            }
        }
    }

    pub fn replace_selection(&mut self, insertion: &str) -> (Vec<i32>, Vec<InputEvent>) {
        let Some(tag) = self.focused() else {
            return Default::default();
        };
        let entry = self.entries.get_mut(&tag).unwrap();
        if !entry.config.editable
            || !entry.preedit.is_empty()
            || !entry.replace_range(entry.selection_range(), insertion)
        {
            return Default::default();
        }
        entry.event_count = entry.event_count.saturating_add(1);
        (
            vec![tag],
            vec![
                entry.event(tag, InputEventKind::Change),
                entry.event(tag, InputEventKind::SelectionChange),
            ],
        )
    }

    pub fn ime(&mut self, input: ImeInput) -> (Vec<i32>, Vec<InputEvent>) {
        let Some(tag) = self.ime_target() else {
            return (Vec::new(), Vec::new());
        };
        let mut events = Vec::new();
        match input {
            ImeInput::Enabled => (Vec::new(), Vec::new()),
            ImeInput::Disabled => {
                let changed = self.commit_preedit_internal(tag, &mut events);
                (if changed { vec![tag] } else { Vec::new() }, events)
            }
            ImeInput::Preedit { text, cursor } => {
                let Some(entry) = self.entries.get_mut(&tag) else {
                    return (Vec::new(), Vec::new());
                };
                if text.is_empty() {
                    if entry.preedit.is_empty() {
                        return (Vec::new(), Vec::new());
                    }
                    entry.clear_preedit();
                    return (vec![tag], Vec::new());
                }
                if text.len() > MAX_INPUT_BYTES
                    || text
                        .chars()
                        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
                {
                    return (Vec::new(), Vec::new());
                }
                let clamped_cursor = cursor.map(|(s, e)| {
                    let s = floor_char_boundary(&text, s.min(text.len()));
                    let e = floor_char_boundary(&text, e.min(text.len())).max(s);
                    (s, e)
                });
                if entry.preedit == text && entry.preedit_cursor == clamped_cursor {
                    return (Vec::new(), Vec::new());
                }
                entry.preedit = text;
                entry.preedit_cursor = clamped_cursor;
                entry.keep_caret_visible = true;
                (vec![tag], Vec::new())
            }
            ImeInput::Commit(text) => {
                let Some(entry) = self.entries.get_mut(&tag) else {
                    return (Vec::new(), Vec::new());
                };
                let had_preedit = !entry.preedit.is_empty();
                entry.clear_preedit();
                if text.is_empty() {
                    return (if had_preedit { vec![tag] } else { Vec::new() }, Vec::new());
                }
                let range = entry.selection_range();
                if entry.replace_range(range, &text) {
                    entry.event_count = entry.event_count.saturating_add(1);
                    events.push(entry.event(tag, InputEventKind::Change));
                    events.push(entry.event(tag, InputEventKind::SelectionChange));
                    (vec![tag], events)
                } else {
                    (if had_preedit { vec![tag] } else { Vec::new() }, Vec::new())
                }
            }
        }
    }

    pub fn set_caret_at_byte(
        &mut self,
        tag: i32,
        byte_offset: usize,
        extend: bool,
    ) -> (Vec<i32>, Vec<InputEvent>) {
        let mut dirty = Vec::new();
        let mut events = Vec::new();
        let was_focused = self.focused == Some(tag);
        if !was_focused {
            let Some((focus_dirty, focus_events)) = self.focus(tag) else {
                return (Vec::new(), Vec::new());
            };
            dirty.extend(focus_dirty);
            events.extend(focus_events);
        } else if self.commit_preedit_internal(tag, &mut events) {
            dirty.push(tag);
        }
        let Some(entry) = self.entries.get_mut(&tag) else {
            return (dirty, events);
        };
        let pos = floor_char_boundary(&entry.text, byte_offset.min(entry.text.len()));
        let old_sel = (entry.anchor, entry.head);
        entry.head = pos;
        if !extend || !was_focused {
            entry.anchor = pos;
        }
        entry.goal_x = None;
        entry.keep_caret_visible = true;
        if (entry.anchor, entry.head) != old_sel {
            if !dirty.contains(&tag) {
                dirty.push(tag);
            }
            if !was_focused
                && let Some(focus_event) = events
                    .iter_mut()
                    .rev()
                    .find(|e| e.tag == tag && e.kind == InputEventKind::Focus)
            {
                focus_event.selection = entry.selection_utf16();
            }
            events.push(entry.event(tag, InputEventKind::SelectionChange));
        }
        (dirty, events)
    }

    pub fn key<FVertical, FLineEdge>(
        &mut self,
        input: KeyInput,
        tab_order: &[i32],
        vertical_move: FVertical,
        line_edge: FLineEdge,
    ) -> (Vec<i32>, Vec<InputEvent>)
    where
        FVertical: FnOnce(i32, &InputEntry, bool, Option<f32>) -> (usize, Option<f32>),
        FLineEdge: FnOnce(i32, &InputEntry, bool) -> usize,
    {
        let Some(tag) = self.focused else {
            return (Vec::new(), Vec::new());
        };
        let Some(entry) = self.entries.get(&tag) else {
            return (Vec::new(), Vec::new());
        };
        if !entry.config.editable {
            return (Vec::new(), Vec::new());
        }

        let mods = input.modifiers;
        let primary = if cfg!(target_os = "macos") {
            mods.super_key
        } else {
            mods.control
        };
        let word_mod = if cfg!(target_os = "macos") {
            mods.alt
        } else {
            mods.control
        };

        // Handle Escape during preedit (cancels preedit).
        if !entry.preedit.is_empty() {
            match input.key {
                Key::Escape => {
                    if let Some(entry) = self.entries.get_mut(&tag) {
                        entry.clear_preedit();
                    }
                    return (vec![tag], Vec::new());
                }
                Key::Enter => {
                    // Commit pending preedit before submitting/newline.
                }
                _ => return (Vec::new(), Vec::new()),
            }
        }

        let mut events = Vec::new();
        let mut dirty = Vec::new();

        // Select All: Cmd+A (macOS) or Ctrl+A
        if (primary || mods.control)
            && !mods.alt
            && let Key::Character(ref ch) = input.key
            && ch.eq_ignore_ascii_case("a")
        {
            let entry = self.entries.get_mut(&tag).unwrap();
            let old = (entry.anchor, entry.head);
            entry.anchor = 0;
            entry.head = entry.text.len();
            entry.goal_x = None;
            if (entry.anchor, entry.head) != old {
                dirty.push(tag);
                events.push(entry.event(tag, InputEventKind::SelectionChange));
            }
            return (dirty, events);
        }

        match input.key {
            Key::Tab => {
                let entry = self.entries.get(&tag).unwrap();
                events.push(entry.event(tag, InputEventKind::KeyPress("Tab".into())));
                let editable_tabs: Vec<i32> = tab_order
                    .iter()
                    .copied()
                    .filter(|t| self.entries.get(t).is_some_and(|e| e.config.editable))
                    .collect();
                if editable_tabs.len() > 1
                    && let Some(idx) = editable_tabs.iter().position(|&t| t == tag)
                {
                    let next_idx = if mods.shift {
                        (idx + editable_tabs.len() - 1) % editable_tabs.len()
                    } else {
                        (idx + 1) % editable_tabs.len()
                    };
                    if let Some((focus_dirty, focus_events)) = self.focus(editable_tabs[next_idx]) {
                        dirty.extend(focus_dirty);
                        events.extend(focus_events);
                    }
                }
                (dirty, events)
            }
            Key::Escape => (Vec::new(), Vec::new()),
            Key::Enter => {
                if self.commit_preedit_internal(tag, &mut events) {
                    dirty.push(tag);
                }
                let entry = self.entries.get(&tag).unwrap();
                let multiline = entry.config.multiline;
                let behavior = entry.config.submit_behavior;
                events.push(entry.event(tag, InputEventKind::KeyPress("Enter".into())));
                if multiline && (mods.shift || behavior == SubmitBehavior::Newline) {
                    let entry = self.entries.get_mut(&tag).unwrap();
                    let range = entry.selection_range();
                    if entry.replace_range(range, "\n") {
                        entry.event_count = entry.event_count.saturating_add(1);
                        events.push(entry.event(tag, InputEventKind::Change));
                        events.push(entry.event(tag, InputEventKind::SelectionChange));
                        if !dirty.contains(&tag) {
                            dirty.push(tag);
                        }
                    }
                } else {
                    let entry = self.entries.get(&tag).unwrap();
                    events.push(entry.event(tag, InputEventKind::SubmitEditing));
                    if behavior == SubmitBehavior::BlurAndSubmit {
                        let blur_events = self.blur_internal(tag, true);
                        events.extend(blur_events);
                        if !dirty.contains(&tag) {
                            dirty.push(tag);
                        }
                    }
                }
                (dirty, events)
            }
            Key::Backspace => {
                let entry = self.entries.get_mut(&tag).unwrap();
                events.push(entry.event(tag, InputEventKind::KeyPress("Backspace".into())));
                let mut target = entry.selection_range();
                if target.is_empty() && target.start > 0 {
                    target.start = if cfg!(target_os = "macos") && mods.super_key {
                        if entry.config.multiline {
                            logical_line_start(&entry.text, target.start)
                        } else {
                            0
                        }
                    } else if word_mod && !entry.config.secure {
                        prev_word_boundary(&entry.text, target.start)
                    } else {
                        prev_char_boundary(&entry.text, target.start)
                    };
                }
                if !target.is_empty() && entry.replace_range(target, "") {
                    entry.event_count = entry.event_count.saturating_add(1);
                    events.push(entry.event(tag, InputEventKind::Change));
                    events.push(entry.event(tag, InputEventKind::SelectionChange));
                    dirty.push(tag);
                }
                (dirty, events)
            }
            Key::Delete => {
                let entry = self.entries.get_mut(&tag).unwrap();
                let mut target = entry.selection_range();
                if target.is_empty() && target.end < entry.text.len() {
                    target.end = if word_mod && !entry.config.secure {
                        next_word_boundary(&entry.text, target.end)
                    } else {
                        next_char_boundary(&entry.text, target.end)
                    };
                }
                if !target.is_empty() && entry.replace_range(target, "") {
                    entry.event_count = entry.event_count.saturating_add(1);
                    events.push(entry.event(tag, InputEventKind::Change));
                    events.push(entry.event(tag, InputEventKind::SelectionChange));
                    dirty.push(tag);
                }
                (dirty, events)
            }
            Key::ArrowLeft | Key::ArrowRight | Key::Home | Key::End => {
                let entry = self.entries.get(&tag).unwrap();
                let range = entry.selection_range();
                let head = entry.head;
                let next_pos = match input.key {
                    Key::Home => {
                        if entry.config.multiline && !mods.control && !mods.super_key {
                            line_edge(tag, entry, false)
                        } else {
                            0
                        }
                    }
                    Key::End => {
                        if entry.config.multiline && !mods.control && !mods.super_key {
                            line_edge(tag, entry, true)
                        } else {
                            entry.text.len()
                        }
                    }
                    Key::ArrowLeft => {
                        if cfg!(target_os = "macos") && mods.super_key {
                            if entry.config.multiline {
                                line_edge(tag, entry, false)
                            } else {
                                0
                            }
                        } else if !mods.shift && !word_mod && !range.is_empty() {
                            range.start
                        } else if word_mod && !entry.config.secure {
                            prev_word_boundary(&entry.text, head)
                        } else {
                            prev_char_boundary(&entry.text, head)
                        }
                    }
                    Key::ArrowRight => {
                        if cfg!(target_os = "macos") && mods.super_key {
                            if entry.config.multiline {
                                line_edge(tag, entry, true)
                            } else {
                                entry.text.len()
                            }
                        } else if !mods.shift && !word_mod && !range.is_empty() {
                            range.end
                        } else if word_mod && !entry.config.secure {
                            next_word_boundary(&entry.text, head)
                        } else {
                            next_char_boundary(&entry.text, head)
                        }
                    }
                    _ => head,
                };
                let entry = self.entries.get_mut(&tag).unwrap();
                let old = (entry.anchor, entry.head);
                entry.head = floor_char_boundary(&entry.text, next_pos.min(entry.text.len()));
                if !mods.shift {
                    entry.anchor = entry.head;
                }
                entry.goal_x = None;
                entry.keep_caret_visible = true;
                if (entry.anchor, entry.head) != old {
                    dirty.push(tag);
                    events.push(entry.event(tag, InputEventKind::SelectionChange));
                }
                (dirty, events)
            }
            Key::ArrowUp | Key::ArrowDown => {
                let down = input.key == Key::ArrowDown;
                let (next_pos, next_goal) = {
                    let entry = self.entries.get(&tag).unwrap();
                    if !entry.config.multiline || (cfg!(target_os = "macos") && mods.super_key) {
                        (if down { entry.text.len() } else { 0 }, None)
                    } else {
                        vertical_move(tag, entry, down, entry.goal_x)
                    }
                };
                let entry = self.entries.get_mut(&tag).unwrap();
                let old = (entry.anchor, entry.head);
                entry.head = floor_char_boundary(&entry.text, next_pos.min(entry.text.len()));
                if !mods.shift {
                    entry.anchor = entry.head;
                }
                entry.goal_x = next_goal;
                entry.keep_caret_visible = true;
                if (entry.anchor, entry.head) != old {
                    dirty.push(tag);
                    events.push(entry.event(tag, InputEventKind::SelectionChange));
                }
                (dirty, events)
            }
            Key::Character(ch) => {
                if mods.control || mods.super_key {
                    return (Vec::new(), Vec::new());
                }
                let raw = input.text.as_deref().unwrap_or(&ch);
                if raw.is_empty()
                    || raw
                        .chars()
                        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
                {
                    return (Vec::new(), Vec::new());
                }
                let entry = self.entries.get_mut(&tag).unwrap();
                events.push(entry.event(tag, InputEventKind::KeyPress(raw.to_owned())));
                let range = entry.selection_range();
                if entry.replace_range(range, raw) {
                    entry.event_count = entry.event_count.saturating_add(1);
                    events.push(entry.event(tag, InputEventKind::Change));
                    events.push(entry.event(tag, InputEventKind::SelectionChange));
                    dirty.push(tag);
                }
                (dirty, events)
            }
        }
    }
}

fn extract_prop_text(props: &Value) -> Option<String> {
    props["text"]
        .as_str()
        .or_else(|| props["value"].as_str())
        .map(str::to_owned)
}

fn extract_prop_selection(props: &Value) -> Option<(i32, i32)> {
    let sel = props.get("selection")?;
    let start = number(&sel["start"])? as i32;
    let end = number(&sel["end"]).map_or(start, |v| v as i32).max(start);
    Some((start.max(0), end.max(0)))
}

pub fn normalize_text(text: &str, multiline: bool) -> String {
    if multiline {
        if text.contains('\r') || text.contains(['\u{2028}', '\u{2029}']) {
            text.replace("\r\n", "\n")
                .replace('\r', "\n")
                .replace(['\u{2028}', '\u{2029}'], "")
        } else {
            text.to_owned()
        }
    } else if text.contains(['\r', '\n', '\u{2028}', '\u{2029}']) {
        text.replace(['\r', '\n', '\u{2028}', '\u{2029}'], "")
    } else {
        text.to_owned()
    }
}

pub fn floor_char_boundary(text: &str, index: usize) -> usize {
    let mut i = index.min(text.len());
    while i > 0 && !text.is_char_boundary(i) {
        i -= 1;
    }
    i
}

pub fn byte_to_utf16(text: &str, byte_idx: usize) -> i32 {
    let clamped = floor_char_boundary(text, byte_idx);
    text[..clamped].encode_utf16().count() as i32
}

pub fn utf16_to_byte(text: &str, units: usize) -> usize {
    let mut seen = 0usize;
    for (byte_idx, ch) in text.char_indices() {
        let len = ch.len_utf16();
        if seen + len > units {
            return byte_idx;
        }
        seen += len;
        if seen == units {
            return byte_idx + ch.len_utf8();
        }
    }
    text.len()
}

fn truncate_utf16(text: &str, max_units: usize) -> &str {
    let mut units = 0usize;
    for (byte_idx, ch) in text.char_indices() {
        let len = ch.len_utf16();
        if units + len > max_units {
            return &text[..byte_idx];
        }
        units += len;
    }
    text
}

pub fn prev_char_boundary(text: &str, byte_idx: usize) -> usize {
    let clamped = floor_char_boundary(text, byte_idx);
    text[..clamped]
        .grapheme_indices(true)
        .next_back()
        .map_or(0, |(i, _)| i)
}

pub fn next_char_boundary(text: &str, byte_idx: usize) -> usize {
    let clamped = floor_char_boundary(text, byte_idx);
    text[clamped..]
        .graphemes(true)
        .next()
        .map_or(text.len(), |s| clamped + s.len())
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn prev_word_boundary(text: &str, byte_idx: usize) -> usize {
    let clamped = floor_char_boundary(text, byte_idx);
    let mut iter = text[..clamped].char_indices().rev().peekable();
    while let Some(&(_, c)) = iter.peek() {
        if !c.is_whitespace() {
            break;
        }
        iter.next();
    }
    let Some(&(last_i, first_c)) = iter.peek() else {
        return 0;
    };
    let word = is_word_char(first_c);
    let mut pos = last_i;
    for (i, c) in iter {
        if c.is_whitespace() || is_word_char(c) != word {
            break;
        }
        pos = i;
    }
    pos
}

fn next_word_boundary(text: &str, byte_idx: usize) -> usize {
    let clamped = floor_char_boundary(text, byte_idx);
    let mut iter = text[clamped..].char_indices().peekable();
    while let Some(&(_, c)) = iter.peek() {
        if !c.is_whitespace() {
            break;
        }
        iter.next();
    }
    let Some(&(_, first_c)) = iter.peek() else {
        return text.len();
    };
    let word = is_word_char(first_c);
    for (i, c) in iter {
        if c.is_whitespace() || is_word_char(c) != word {
            return clamped + i;
        }
    }
    text.len()
}

fn logical_line_start(text: &str, byte_idx: usize) -> usize {
    let clamped = floor_char_boundary(text, byte_idx);
    text[..clamped].rfind('\n').map_or(0, |i| i + 1)
}

fn logical_to_masked_byte(text: &str, byte_idx: usize) -> usize {
    let clamped = floor_char_boundary(text, byte_idx);
    text[..clamped]
        .chars()
        .map(|c| if c == '\n' { 1 } else { '•'.len_utf8() })
        .sum()
}

fn masked_to_logical_byte(text: &str, masked_byte: usize) -> usize {
    let mut acc = 0usize;
    for (byte_idx, c) in text.char_indices() {
        if acc >= masked_byte {
            return byte_idx;
        }
        acc += if c == '\n' { 1 } else { '•'.len_utf8() };
    }
    text.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_and_byte_conversions_handle_korean_and_emoji() {
        let s = "a한😀b";
        assert_eq!(byte_to_utf16(s, 0), 0);
        assert_eq!(byte_to_utf16(s, 1), 1); // after 'a'
        assert_eq!(byte_to_utf16(s, 4), 2); // after '한' (3 bytes, 1 UTF-16 unit)
        assert_eq!(byte_to_utf16(s, 8), 4); // after '😀' (4 bytes, 2 UTF-16 units)
        assert_eq!(byte_to_utf16(s, 9), 5); // after 'b'

        assert_eq!(utf16_to_byte(s, 0), 0);
        assert_eq!(utf16_to_byte(s, 1), 1);
        assert_eq!(utf16_to_byte(s, 2), 4);
        assert_eq!(utf16_to_byte(s, 3), 4); // middle of surrogate pair snaps cleanly
        assert_eq!(utf16_to_byte(s, 4), 8);
        assert_eq!(utf16_to_byte(s, 5), 9);
        assert_eq!(utf16_to_byte(s, 99), 9);
    }

    #[test]
    fn caret_steps_over_combining_marks_flags_and_joined_emoji() {
        for cluster in ["e\u{301}", "🇰🇷", "👨‍👩‍👧‍👦", "👍🏽", "한"]
        {
            let text = format!("a{cluster}b");
            assert_eq!(next_char_boundary(&text, 1), text.len() - 1);
            assert_eq!(prev_char_boundary(&text, text.len() - 1), 1);
        }
    }

    #[test]
    fn secure_mask_maps_round_trip() {
        let s = "p한😀\nx";
        for (idx, _) in s.char_indices() {
            let m = logical_to_masked_byte(s, idx);
            assert_eq!(masked_to_logical_byte(s, m), idx);
        }
        let m_end = logical_to_masked_byte(s, s.len());
        assert_eq!(masked_to_logical_byte(s, m_end), s.len());
    }
}
