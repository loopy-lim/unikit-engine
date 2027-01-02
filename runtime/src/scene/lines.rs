use super::{Paragraph, Request, measure_request};
use std::ffi::c_void;

#[repr(C)]
struct TextLine {
    start: u32,
    end: u32,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    descender: f32,
    cap_height: f32,
    ascender: f32,
    x_height: f32,
}
const _: () = assert!(size_of::<TextLine>() == 40);

type Sink = unsafe extern "C" fn(*mut c_void, *const TextLine, u32) -> i32;

fn lines(text: &str, paragraph: &Paragraph) -> Option<Vec<TextLine>> {
    if text.is_empty() {
        return Some(Vec::new());
    }
    if paragraph.line_number() > 65536 {
        return None;
    }
    let mut units = 0;
    let mut bytes = 0;
    let mut at = |offset: usize| {
        while units < offset {
            let ch = text[bytes..].chars().next()?;
            units += ch.len_utf16();
            bytes += ch.len_utf8();
        }
        (offset == units).then_some(bytes as u32)
    };
    let mut y = 0.;
    let mut result = Vec::new();
    let mut start = 0;
    for line in paragraph.get_line_metrics() {
        let end = at(line.end_including_newline)?;
        let (mut cap, mut x_height) = (0_f32, 0_f32);
        for (_, style) in line.get_style_metrics(0..usize::MAX) {
            cap = cap.max(style.font_metrics.cap_height);
            x_height = x_height.max(style.font_metrics.x_height);
        }
        let x = line.left as f32;
        let width = line.width as f32;
        let height = line.height as f32;
        let ascender = line.baseline as f32 - y;
        let descender = ascender - height;
        if ![x, y, width, height, ascender, descender, cap, x_height]
            .iter()
            .all(|v| v.is_finite())
        {
            return None;
        }
        result.push(TextLine {
            start,
            end,
            x,
            y,
            width,
            height,
            ascender,
            descender,
            cap_height: cap,
            x_height,
        });
        start = end;
        y += height;
    }
    Some(result)
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_measure_lines(
    req: *const Request,
    context: *mut c_void,
    sink: Option<Sink>,
) -> i32 {
    let Some(sink) = sink else { return 1 };
    if context.is_null() {
        return 1;
    }
    let emit = |_: &Request, text: &str, paragraph: &Paragraph| {
        let Some(result) = lines(text, paragraph) else {
            return 1;
        };
        unsafe { sink(context, result.as_ptr(), result.len() as u32) }
    };
    unsafe { measure_request(req, emit) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Style, styled_paragraph};

    #[test]
    fn utf16_ranges_preserve_source_bytes_and_newlines() {
        let text = "Go 🙂한\n\nwide words mixed case\n";
        let style = Style {
            size: 20.,
            ..Default::default()
        };
        let p = styled_paragraph(text, style, 100., &[], 0, false, 0., f32::INFINITY);
        let measured = lines(text, &p).unwrap();
        assert_eq!(measured.len(), p.line_number());
        assert!(measured.len() >= 5);
        assert_eq!(&text[..measured[0].end as usize], "Go 🙂한\n");
        let joined: String = measured
            .iter()
            .map(|l| &text[l.start as usize..l.end as usize])
            .collect();
        assert_eq!(joined, text);
        let last = measured.last().unwrap();
        assert_eq!(last.start, last.end);
        assert!(measured.windows(2).all(|l| l[0].y + l[0].height == l[1].y));
        let first = &measured[0];
        assert!(
            first.cap_height > 0.
                && first.x_height > 0.
                && first.descender < 0.
                && first.ascender > 0.
        );
    }
}
