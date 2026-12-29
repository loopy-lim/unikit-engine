use serde_json::Value;
use taffy::prelude::*;

pub fn number(v: &Value) -> Option<f32> {
    v.as_f64()
        .filter(|v| v.abs() <= 1_000_000.)
        .map(|v| v as f32)
}

pub fn color(v: &Value) -> Option<u32> {
    v.as_i64()
        .filter(|v| (i32::MIN as i64..=u32::MAX as i64).contains(v))
        .map(|v| v as u32)
}

fn unit<T: FromLength + FromPercent>(v: &Value) -> Option<T> {
    if let Some(n) = number(v) {
        return Some(length(n));
    }
    let n = v.as_str()?.strip_suffix('%')?.parse::<f32>().ok()?;
    (n.abs() <= 1000.).then(|| percent(n / 100.))
}

fn edges<T: FromLength + FromPercent>(p: &Value, key: &str) -> Rect<T> {
    let edge = |side: &str, axis: &str| {
        unit(&p[format!("{key}{side}")])
            .or_else(|| unit(&p[format!("{key}{axis}")]))
            .or_else(|| unit(&p[key]))
            .unwrap_or_else(|| length(0.))
    };
    Rect {
        left: edge("Left", "Horizontal"),
        right: edge("Right", "Horizontal"),
        top: edge("Top", "Vertical"),
        bottom: edge("Bottom", "Vertical"),
    }
}

fn align(v: &Value) -> Option<AlignItems> {
    Some(match v.as_str()? {
        "flex-start" => AlignItems::FLEX_START,
        "flex-end" => AlignItems::FLEX_END,
        "center" => AlignItems::CENTER,
        "stretch" => AlignItems::STRETCH,
        "baseline" => AlignItems::BASELINE,
        _ => return None,
    })
}

fn justify(v: &Value) -> Option<AlignContent> {
    Some(match v.as_str()? {
        "flex-start" => AlignContent::FLEX_START,
        "flex-end" => AlignContent::FLEX_END,
        "center" => AlignContent::CENTER,
        "stretch" => AlignContent::STRETCH,
        "space-between" => AlignContent::SPACE_BETWEEN,
        "space-around" => AlignContent::SPACE_AROUND,
        "space-evenly" => AlignContent::SPACE_EVENLY,
        _ => return None,
    })
}

pub fn style(p: &Value) -> Style {
    let flex = number(&p["flex"]).unwrap_or_default();
    let dim = |key: &str| unit(&p[key]).unwrap_or_else(auto);
    let gap = |key: &str| {
        unit(&p[key])
            .or_else(|| unit(&p["gap"]))
            .unwrap_or_else(zero)
    };
    let inset = |key: &str| unit(&p[key]).unwrap_or_else(auto);
    Style {
        display: if p["display"] == "none" {
            Display::None
        } else {
            Display::Flex
        },
        position: if p["position"] == "absolute" {
            Position::Absolute
        } else {
            Position::Relative
        },
        inset: Rect {
            left: inset("left"),
            right: inset("right"),
            top: inset("top"),
            bottom: inset("bottom"),
        },
        size: Size {
            width: dim("width"),
            height: dim("height"),
        },
        min_size: Size {
            width: unit(&p["minWidth"]).unwrap_or_else(zero),
            height: unit(&p["minHeight"]).unwrap_or_else(zero),
        },
        max_size: Size {
            width: inset("maxWidth"),
            height: inset("maxHeight"),
        },
        aspect_ratio: number(&p["aspectRatio"]).filter(|n| *n > 0.),
        margin: edges(p, "margin"),
        padding: edges::<LengthPercentage>(p, "padding")
            .map(|v| if v.into_raw().value() < 0. { zero() } else { v }),
        border: Rect::length(number(&p["borderWidth"]).unwrap_or_default().max(0.)),
        gap: Size {
            width: gap("columnGap"),
            height: gap("rowGap"),
        },
        flex_direction: match p["flexDirection"].as_str() {
            Some("row") => FlexDirection::Row,
            Some("row-reverse") => FlexDirection::RowReverse,
            Some("column-reverse") => FlexDirection::ColumnReverse,
            _ => FlexDirection::Column,
        },
        flex_wrap: match p["flexWrap"].as_str() {
            Some("wrap") => FlexWrap::Wrap,
            Some("wrap-reverse") => FlexWrap::WrapReverse,
            _ => FlexWrap::NoWrap,
        },
        flex_grow: number(&p["flexGrow"]).unwrap_or(flex).max(0.),
        flex_shrink: number(&p["flexShrink"]).unwrap_or(-flex).max(0.),
        flex_basis: if flex > 0. && p["flexBasis"].is_null() {
            zero()
        } else {
            dim("flexBasis")
        },
        justify_content: justify(&p["justifyContent"]).unwrap_or(AlignContent::FLEX_START),
        align_content: justify(&p["alignContent"]).unwrap_or(AlignContent::FLEX_START),
        align_items: align(&p["alignItems"]).unwrap_or(AlignItems::STRETCH),
        align_self: align(&p["alignSelf"]),
        ..Default::default()
    }
}
