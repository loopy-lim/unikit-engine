use super::{Node, UnicodeSegmentation};
use std::{collections::VecDeque, sync::Arc};

#[derive(Clone)]
struct Snapshot {
    text: Arc<str>,
    anchor: usize,
    head: usize,
}

#[derive(Clone, Default)]
struct Stack(VecDeque<Snapshot>);

impl Stack {
    fn push(&mut self, value: Snapshot) {
        self.0.push_back(value);
        let mut bytes: usize = self.0.iter().map(|item| item.text.len()).sum();
        while self.0.len() > 64 || bytes > 1024 * 1024 {
            bytes -= self.0.pop_front().unwrap().text.len();
        }
    }
}

#[derive(Clone, Default)]
pub(super) struct History {
    undo: Stack,
    redo: Stack,
}

impl Node {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            text: Arc::from(self.text.as_str()),
            anchor: self.editor.anchor,
            head: self.editor.head,
        }
    }

    pub(super) fn remember(&mut self) {
        if self.secure() {
            self.editor.history = None;
            return;
        }
        let before = self.snapshot();
        let h = Arc::make_mut(self.editor.history.get_or_insert_with(Arc::default));
        h.redo.0.clear();
        h.undo.push(before);
    }

    pub(super) fn restore(&mut self, redo: bool) -> bool {
        if self.secure() {
            return false;
        }
        let Some(h) = &self.editor.history else {
            return false;
        };
        let from = if redo { &h.redo } else { &h.undo };
        let Some(target) = from.0.back() else {
            return false;
        };
        if target.text.encode_utf16().count() > self.data.input_limit as usize {
            return false;
        }
        let before = self.snapshot();
        let h = Arc::make_mut(self.editor.history.as_mut().unwrap());
        let (from, to) = if redo {
            (&mut h.redo, &mut h.undo)
        } else {
            (&mut h.undo, &mut h.redo)
        };
        let target = from.0.pop_back().unwrap();
        to.push(before);
        self.text = target.text.to_string();
        self.editor.anchor = target.anchor;
        self.editor.head = target.head;
        self.editor.clear_preedit();
        true
    }
}

pub(super) fn word_edge(text: &str, head: usize, forward: bool) -> usize {
    fn span<'a>(items: impl Iterator<Item = &'a str>) -> usize {
        let mut bytes = 0;
        let mut in_word = false;
        for grapheme in items {
            let ch = grapheme.chars().next().unwrap();
            if ch.is_alphanumeric() || ch == '_' {
                in_word = true;
            } else if in_word {
                break;
            } else if !ch.is_whitespace() {
                return bytes + grapheme.len();
            }
            bytes += grapheme.len();
        }
        bytes
    }
    if forward {
        head + span(text[head..].graphemes(true))
    } else {
        head - span(text[..head].graphemes(true).rev())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_keep_composed_characters_and_emoji_intact() {
        let parts = ["한글", " a_b2e\u{301}", "👩‍💻", "!", "  "];
        let text = parts.concat();
        let mut head = 0;
        for part in parts {
            assert_eq!(word_edge(&text, head, true), head + part.len());
            head += part.len();
        }
        assert_eq!(word_edge(&text, head, false), head - 3);
        assert_eq!(word_edge(&text, head - 3, false), parts[..2].concat().len());
        assert_eq!(word_edge(&text, 0, false), 0);
    }

    #[test]
    fn edits_restore_selection_reject_limits_and_discard_redo_on_branch() {
        let mut n = Node::default();
        n.data.input_limit = 4;
        assert!(n.replace(0..0, "a😀b"));
        n.editor.anchor = 5;
        n.editor.head = 1;
        assert!(n.replace(1..5, "z"));
        let mut copy = n.clone();
        n.data.input_limit = 3;
        assert!(!n.restore(false));
        n.data.input_limit = 4;
        assert!(n.restore(false));
        assert_eq!(n.text, "a😀b");
        assert_eq!((n.editor.anchor, n.editor.head), (5, 1));
        assert!(!n.replace(1..5, "xyz"));
        assert!(n.restore(true));
        assert_eq!(n.text, "azb");
        assert!(n.restore(false));
        assert!(n.replace(1..5, "!"));
        assert!(!n.restore(true));
        assert!(copy.restore(false));
        assert!(copy.restore(true));
        assert_eq!(copy.text, "azb");
    }

    #[test]
    fn snapshot_budget_counts_utf8_bytes() {
        let mut stack = Stack::default();
        let half: Arc<str> = "😀".repeat(128 * 1024).into();
        for text in [half.clone(), half, Arc::from("x")] {
            stack.push(Snapshot {
                text,
                anchor: 0,
                head: 0,
            });
        }
        assert_eq!(stack.0.len(), 2);
        assert_eq!(&*stack.0.back().unwrap().text, "x");
    }

    #[test]
    fn secure_edits_leave_no_snapshots() {
        let mut n = Node::default();
        n.data.input_flags = super::super::SECURE;
        n.data.input_limit = 7;
        assert!(n.replace(0..0, "secret"));
        assert!(n.editor.history.is_none());
        assert!(!n.restore(false));
        assert!(!n.restore(true));
        n.data.input_flags = 0;
        assert!(n.replace(0..0, "x"));
        assert!(n.editor.history.is_some());
        n.data.input_flags = super::super::SECURE;
        assert!(n.replace(0..1, "y"));
        assert!(n.editor.history.is_none());
        assert!(!n.restore(false));
        assert_eq!(n.text, "ysecret");
    }

    #[test]
    fn oldest_snapshots_are_bounded() {
        let mut n = Node::default();
        n.data.input_limit = 100;
        for i in 0..70 {
            assert!(n.replace(i..i, "a"));
        }
        for _ in 0..64 {
            assert!(n.restore(false));
        }
        assert!(!n.restore(false));
        assert_eq!(n.text.len(), 6);
    }
}
