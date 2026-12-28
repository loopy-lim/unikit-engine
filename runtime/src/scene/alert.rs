use super::action::Action;
#[cfg(feature = "runtime")]
use std::sync::Arc;

#[derive(Debug)]
struct Dialog {
    title: String,
    message: String,
    dark: bool,
    sheet: bool,
    buttons: Vec<Action>,
    cancel: Option<usize>,
    initial: usize,
}

fn word(data: &mut &[u8]) -> Option<u32> {
    Some(u32::from_le_bytes(data.split_off(..4)?.try_into().ok()?))
}

fn text(data: &mut &[u8], limit: usize) -> Option<String> {
    let len = word(data)? as usize;
    if len > limit {
        return None;
    }
    let value = str::from_utf8(data.split_off(..len)?).ok()?;
    (!value.contains('\0')).then(|| value.to_owned())
}

fn decode(mut data: &[u8]) -> Option<Dialog> {
    if data.len() > 65536 {
        return None;
    }
    let sheet = match word(&mut data)? {
        1 => false,
        2 => true,
        _ => return None,
    };
    let theme = word(&mut data)?;
    let count = word(&mut data)? as usize;
    if !(1..=2).contains(&theme) || !(1..=32).contains(&count) {
        return None;
    }
    let title = text(&mut data, 4096)?;
    let message = text(&mut data, 16384)?;
    let mut buttons = Vec::with_capacity(count);
    let mut cancel = None;
    let mut preferred = None;
    let mut destructive = None;
    let allowed = if sheet { 1 | 2 | 8 } else { 1 | 2 | 4 };
    for i in 0..count {
        let flags = word(&mut data)?;
        if flags & !allowed != 0
            || flags & 3 == 3
            || (flags & 1 != 0 && cancel.replace(i).is_some())
            || (!sheet && flags & 2 != 0 && destructive.replace(i).is_some())
            || (flags & 4 != 0 && preferred.replace(i).is_some())
        {
            return None;
        }
        let title = text(&mut data, 1024)?;
        if title.is_empty() {
            return None;
        }
        buttons.push(Action {
            title,
            destructive: flags & 2 != 0,
            disabled: flags & 8 != 0,
            ..Action::default()
        });
    }
    if !data.is_empty() {
        return None;
    }
    let cancel = cancel.filter(|&i| !buttons[i].disabled);
    let initial = preferred
        .or_else(|| {
            buttons
                .iter()
                .enumerate()
                .position(|(i, b)| !b.disabled && !b.destructive && cancel != Some(i))
        })
        .or(cancel)
        .or_else(|| buttons.iter().position(|b| !b.disabled))?;
    Some(Dialog {
        title,
        message,
        dark: theme == 2,
        sheet,
        buttons,
        cancel,
        initial,
    })
}

#[cfg(feature = "runtime")]
#[derive(Clone)]
pub(crate) struct Alert {
    epoch: u64,
    request: u64,
    dialog: Arc<Dialog>,
    id: u64,
    selected: usize,
    pressed: Option<usize>,
    presented: bool,
    scroll: Option<f32>,
    text_scroll: f32,
}

#[cfg(feature = "runtime")]
mod native;

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(flags: &[u32]) -> Vec<u8> {
        let mut data: Vec<u8> = [1, 2, flags.len() as u32, 2]
            .into_iter()
            .flat_map(u32::to_le_bytes)
            .collect();
        data.extend_from_slice(b"Hi");
        data.extend(0u32.to_le_bytes());
        for &flag in flags {
            data.extend(flag.to_le_bytes());
            data.extend(3u32.to_le_bytes());
            data.extend("예".as_bytes());
        }
        data
    }

    #[test]
    fn alert_button_roles_and_preference() {
        let dialog = decode(&fixture(&[2, 1, 4])).unwrap();
        assert_eq!(dialog.title, "Hi");
        assert!(dialog.dark && dialog.message.is_empty());
        assert_eq!(dialog.buttons[1].title, "예");
        assert_eq!(dialog.cancel, Some(1));
        assert_eq!(dialog.initial, 2);
        assert_eq!(decode(&fixture(&[2, 1])).unwrap().initial, 1);
        assert_eq!(decode(&fixture(&[1, 0])).unwrap().initial, 1);
        assert_eq!(decode(&fixture(&[5, 0])).unwrap().initial, 0);
    }

    fn sheet(flags: &[u32]) -> Option<Dialog> {
        let mut data = fixture(flags);
        data[0] = 2;
        decode(&data)
    }

    #[test]
    fn sheet_roles_skip_disabled_and_preserve_indices() {
        let d = sheet(&[8, 2, 8, 2, 0, 1, 8]).unwrap();
        assert!(d.sheet && d.buttons[1].destructive && d.buttons[3].destructive);
        assert_eq!((d.initial, d.cancel), (4, Some(5)));
        assert!(d.buttons[0].disabled && d.buttons[6].disabled);
        let single = sheet(&[9, 2, 10]).unwrap();
        assert_eq!((single.cancel, single.initial), (None, 1));
        assert_eq!(sheet(&[2, 8, 1]).unwrap().initial, 2);
    }

    #[test]
    fn reject_unusable_sheets_and_cross_format_flags() {
        for flags in [
            &[][..],
            &[8, 9, 10],
            &[1, 9],
            &[0, 4],
            &[0, 3],
            &[0, 16],
            &[0; 33],
        ] {
            assert!(sheet(flags).is_none());
        }
        assert!(decode(&fixture(&[0, 8])).is_none());
        let mut other = fixture(&[0]);
        other[0] = 3;
        assert!(decode(&other).is_none());
    }

    #[test]
    fn reject_ambiguous_invalid_and_partial_alerts() {
        for flags in [&[][..], &[1, 1], &[2, 2], &[4, 4], &[3], &[8], &[0; 33]] {
            assert!(decode(&fixture(flags)).is_none());
        }
        let mut data = fixture(&[1]);
        for n in 0..data.len() {
            assert!(decode(&data[..n]).is_none());
        }
        data.push(0);
        assert!(decode(&data).is_none());
        data.pop();
        for byte in [0, 255] {
            data[16] = byte;
            assert!(decode(&data).is_none());
        }
        data[16] = b'H';
        data[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode(&data).is_none());
        let mut invalid_theme = fixture(&[0]);
        invalid_theme[4] = 0;
        assert!(decode(&invalid_theme).is_none());
    }
}
