#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub(super) struct Action {
    pub(super) title: String,
    pub(super) disabled: bool,
    pub(super) destructive: bool,
    pub(super) children: Vec<Action>,
}

pub(super) fn menu_actions(mut bytes: &[u8]) -> Option<Vec<Action>> {
    fn read(bytes: &mut &[u8], remaining: &mut usize, depth: u8) -> Option<Action> {
        if depth > 4 || *remaining == 0 {
            return None;
        }
        *remaining -= 1;
        let flags = u32::from_ne_bytes(bytes.get(..4)?.try_into().ok()?);
        let count = (flags >> 2) as usize;
        let len = u32::from_ne_bytes(bytes.get(4..8)?.try_into().ok()?) as usize;
        if len > 4096 || count > *remaining {
            return None;
        }
        let title = str::from_utf8(bytes.get(8..8 + len)?).ok()?.to_owned();
        *bytes = &bytes[8 + len..];
        let mut children = Vec::with_capacity(count);
        for _ in 0..count {
            children.push(read(bytes, remaining, depth + 1)?);
        }
        Some(Action {
            title,
            disabled: flags & 1 != 0,
            destructive: flags & 2 != 0,
            children,
        })
    }
    let mut remaining = 128;
    let mut actions = Vec::new();
    while !bytes.is_empty() {
        actions.push(read(&mut bytes, &mut remaining, 1)?);
    }
    Some(actions)
}

pub(super) fn step_selection(
    actions: &[Action],
    current: Option<usize>,
    forward: bool,
) -> Option<usize> {
    let len = actions.len();
    if len == 0 {
        return None;
    }
    let start = current
        .filter(|&i| i < len)
        .unwrap_or(if forward { len - 1 } else { 0 });
    (1..=len)
        .map(|step| (start + if forward { step } else { len - step }) % len)
        .find(|&i| !actions[i].disabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_tree_limits_and_preorder() {
        let record =
            |flags: u32| [flags.to_ne_bytes().as_slice(), &1u32.to_ne_bytes(), b"x"].concat();
        let nested = [record(8), record(1), record(4), record(2), record(0)].concat();
        let root = menu_actions(&nested).unwrap();
        assert_eq!(root.len(), 2);
        assert!(root[0].children[0].disabled);
        assert!(root[0].children[1].children[0].destructive);
        assert!(root[1].children.is_empty());
        for end in 1..36 {
            assert!(menu_actions(&nested[..end]).is_none());
        }
        let path = |n| [record(4).repeat(n), record(0)].concat();
        assert!(menu_actions(&path(3)).is_some());
        assert!(menu_actions(&path(4)).is_none());
        assert!(menu_actions(&record(0).repeat(128)).is_some());
        assert!(menu_actions(&[path(3), record(0).repeat(125)].concat()).is_none());
        assert!(menu_actions(&record(u32::MAX)).is_none());
        let mut invalid = record(0);
        invalid[8] = 0xff;
        assert!(menu_actions(&invalid).is_none());
    }

    #[test]
    fn step_skips_unavailable_actions_and_wraps() {
        let items = [true, false, true, false, true].map(|disabled| Action {
            disabled,
            ..Action::default()
        });
        assert_eq!(step_selection(&[], None, false), None);
        assert_eq!(step_selection(&items[..1], None, true), None);
        assert_eq!(step_selection(&items[..2], Some(1), false), Some(1));
        assert_eq!(step_selection(&items, None, true), Some(1));
        assert_eq!(step_selection(&items, None, false), Some(3));
        assert_eq!(step_selection(&items, Some(1), false), Some(3));
        assert_eq!(step_selection(&items, Some(3), true), Some(1));
        assert_eq!(step_selection(&items, Some(5), false), Some(3));
    }
}
