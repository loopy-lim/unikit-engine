use serde_json::{Value, json};
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{LazyLock, Mutex};

mod renderer;
#[path = "../../clay/src/sdk.rs"]
mod sdk;
use renderer::{Event, LIMIT, Result, dispatch};

#[cfg(test)]
mod tests;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Change {
    op: i32,
    tag: i32,
    parent: i32,
    index: i32,
    kind: i32,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    opacity: f32,
    font_size: f32,
    background: u32,
    foreground: u32,
    text: *const u8,
    length: usize,
    offset_x: f32,
    offset_y: f32,
    clip: u32,
}

const CREATE: i32 = 1;
const DELETE: i32 = 2;
const INSERT: i32 = 4;
const REMOVE: i32 = 8;
const UPDATE: i32 = 16;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Rect {
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

impl Rect {
    fn intersect(self, other: Self) -> Option<Self> {
        let rect = Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        };
        (rect.left < rect.right && rect.top < rect.bottom).then_some(rect)
    }
}

#[derive(Debug, PartialEq)]
enum Coverage {
    Native(Rect),
    Opaque(Rect),
}

#[derive(Default)]
struct Node {
    children: Vec<i32>,
    parent: Option<i32>,
    style: Option<String>,
    frame: [f32; 4],
    offset: [f32; 2],
    clip: bool,
    opaque: bool,
    translucent: bool,
    transparent: bool,
    auto: bool,
    text: Option<Value>,
}

type Tree = HashMap<i32, Node>;
struct Surface {
    tree: Tree,
    ticket: u64,
    viewport: Option<[f32; 3]>,
    dirty: bool,
}

impl Surface {
    fn scene(&self, root: i32, native: &mut Vec<Coverage>) -> Option<Value> {
        let mut scene = json!({"type":"commit"});
        let bounds = Rect {
            left: f32::MIN,
            top: f32::MIN,
            right: f32::MAX,
            bottom: f32::MAX,
        };
        scene["tree"] = Value::Array(draw(
            &self.tree,
            &self.tree[&root],
            native,
            0,
            bounds,
            [0., 0.],
            [0., 0.],
        )?);
        Some(scene)
    }
}

type Surfaces = HashMap<(usize, i32), Surface>;
static SURFACES: LazyLock<Mutex<Surfaces>> = LazyLock::new(Mutex::default);

fn color(rgba: u32) -> String {
    let [r, g, b, a] = rgba.to_be_bytes();
    format!("rgba({r},{g},{b},{:.4})", f32::from(a) / 255.)
}

impl Node {
    unsafe fn update(&mut self, c: &Change) -> Option<()> {
        self.text = None;
        self.style = None;
        self.transparent = false;
        self.auto = false;
        self.opaque = false;
        self.translucent = false;
        self.offset = [c.offset_x, c.offset_y];
        if ![
            c.x,
            c.y,
            c.width,
            c.height,
            c.opacity,
            c.font_size,
            c.offset_x,
            c.offset_y,
        ]
        .iter()
        .all(|n| n.is_finite())
        {
            return None;
        }
        self.frame = [c.x, c.y, c.width, c.height];
        self.clip = c.clip & 1 != 0;
        if c.kind == 0 || c.kind == 3 {
            self.transparent = c.kind == 3;
            return Some(());
        }
        self.translucent = c.opacity < 1.;
        self.auto = c.kind == 4;
        self.opaque = !self.translucent && c.background & 0xff == 0xff;
        self.style = Some(format!(
            "background-color:{};opacity:{};",
            color(c.background),
            c.opacity
        ));
        if c.kind == 2 && c.length != 0 {
            if c.text.is_null() || c.length > 8 * 1024 * 1024 {
                return None;
            }
            let bytes = unsafe { std::slice::from_raw_parts(c.text, c.length) };
            let value = std::str::from_utf8(bytes).ok()?;
            let mut style = format!(
                "position:absolute;left:0px;top:0px;width:{}px;font-size:{}px;color:{};",
                c.width, c.font_size, color(c.foreground)
            );
            if c.clip & 2 != 0 {
                style.push_str("text-align:center;");
            } else if c.clip & 4 != 0 {
                style.push_str("text-align:right;");
            }
            if c.clip & 8 != 0 {
                style.push_str("white-space:nowrap;text-overflow:clip;");
            }
            if c.clip & 32 != 0 {
                style.push_str("font-style:italic;");
            }
            let weight = (c.clip >> 6) & 0xF;
            if weight != 0 {
                style.push_str(&format!("font-weight:{};", weight * 100));
            }
            self.text = Some(json!({"kind":"text", "attrs":{}, "style":style,
                "children":[{"kind":"raw-text", "attrs":{"text":value}}]}));
        }
        Some(())
    }
}

unsafe fn apply(tree: &mut Tree, root: i32, changes: &[Change]) -> Option<()> {
    for c in changes {
        match c.op {
            CREATE if !tree.contains_key(&c.tag) => {
                tree.insert(c.tag, Node::default());
            }
            DELETE if c.tag != root => {
                let node = tree.remove(&c.tag)?;
                if node.parent.is_some() || !node.children.is_empty() {
                    return None;
                }
            }
            INSERT if c.tag != root => {
                let index = usize::try_from(c.index).ok()?;
                let node = tree.get_mut(&c.tag)?;
                if node.parent.replace(c.parent).is_some() {
                    return None;
                }
                unsafe {
                    node.update(c)?;
                }
                let children = &mut tree.get_mut(&c.parent)?.children;
                if index > children.len() {
                    return None;
                }
                children.insert(index, c.tag);
            }
            REMOVE => {
                let index = usize::try_from(c.index).ok()?;
                let children = &mut tree.get_mut(&c.parent)?.children;
                if *children.get(index)? != c.tag {
                    return None;
                }
                children.remove(index);
                tree.get_mut(&c.tag)?.parent = None;
            }
            UPDATE => unsafe {
                tree.get_mut(&c.tag)?.update(c)?;
            },
            _ => return None,
        }
    }
    Some(())
}

fn strip_opaque(native: &mut Vec<Coverage>, start: usize) {
    let mut index = start;
    for i in start..native.len() {
        if matches!(native[i], Coverage::Native(_)) {
            native.swap(index, i);
            index += 1;
        }
    }
    native.truncate(index);
}

fn draw(
    tree: &Tree,
    parent: &Node,
    native: &mut Vec<Coverage>,
    depth: usize,
    clip: Rect,
    origin: [f32; 2],
    painted: [f32; 2],
) -> Option<Vec<Value>> {
    if depth > 128 {
        return None;
    }
    let mut result = Vec::new();
    for tag in &parent.children {
        let node = tree.get(tag)?;
        let [x, y, width, height] = node.frame;
        let left = origin[0] + x;
        let top = origin[1] + y;
        let frame = Rect {
            left,
            top,
            right: left + width,
            bottom: top + height,
        };
        let visible = frame.intersect(clip);
        let Some(paint) = &node.style else {
            if !node.transparent {
                native.extend(visible.map(Coverage::Native));
                continue;
            }
            if visible.is_none() && node.children.is_empty() {
                continue;
            }
            let rect = visible.unwrap_or(Rect {
                left,
                top,
                right: left,
                bottom: top,
            });
            let first_child = native.len();
            let children = draw(
                tree,
                node,
                native,
                depth + 1,
                if node.clip { rect } else { clip },
                [left - node.offset[0], top - node.offset[1]],
                painted,
            )?;
            if node.translucent {
                strip_opaque(native, first_child);
            }
            result.extend(children);
            continue;
        };
        if node.auto && node.children.is_empty() {
            native.extend(visible.map(Coverage::Native));
            continue;
        }
        if node.opaque && !native.is_empty() {
            native.extend(visible.map(Coverage::Opaque));
        }
        if visible.is_none() && (node.clip || node.children.is_empty()) {
            continue;
        }
        let rect = visible.unwrap_or(Rect {
            left,
            top,
            right: left,
            bottom: top,
        });
        let first_child = native.len();
        let mut children = draw(
            tree,
            node,
            native,
            depth + 1,
            if node.clip { rect } else { clip },
            [left - node.offset[0], top - node.offset[1]],
            [rect.left, rect.top],
        )?;
        if node.translucent {
            strip_opaque(native, first_child);
        }
        if rect == frame {
            children.extend(node.text.clone());
        }
        let style = format!(
            "position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;{paint}",
            rect.left - painted[0],
            rect.top - painted[1],
            rect.right - rect.left,
            rect.bottom - rect.top
        );
        let mut view = json!({"kind":"view", "attrs":{}, "style":style});
        view["children"] = Value::Array(children);
        result.push(view);
    }
    Some(result)
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_attach(owner: *const c_void, root: i32) {
    if let Ok(mut surfaces) = SURFACES.lock() {
        surfaces.insert(
            (owner as usize, root),
            Surface {
                tree: Tree::from([(root, Node::default())]),
                ticket: renderer::next_ticket(),
                viewport: None,
                dirty: true,
            },
        );
    }
    renderer::retire_detached();
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_detach(owner: *const c_void, root: i32) {
    if let Ok(mut surfaces) = SURFACES.lock() {
        surfaces.remove(&(owner as usize, root));
    }
    renderer::retire_detached();
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_release(owner: *const c_void) {
    if let Ok(mut surfaces) = SURFACES.lock() {
        surfaces.retain(|&(manager, _), _| manager != owner as usize);
    }
    renderer::retire_detached();
}

#[unsafe(export_name = "unikit_desktop_mount_v2")]
unsafe extern "C" fn unikit_desktop_mount(
    owner: *const c_void,
    root: i32,
    changes: *const Change,
    count: usize,
) -> bool {
    let Ok(mut surfaces) = SURFACES.lock() else {
        return false;
    };
    let key = (owner as usize, root);
    let Some(surface) = surfaces.get_mut(&key) else {
        return false;
    };
    if count == 0 {
        return true;
    }
    if changes.is_null()
        || count > isize::MAX as usize / size_of::<Change>()
        || unsafe {
            apply(
                &mut surface.tree,
                root,
                std::slice::from_raw_parts(changes, count),
            )
        }
        .is_none()
    {
        surfaces.remove(&key);
        drop(surfaces);
        renderer::retire_detached();
        return false;
    }
    surface.dirty = true;
    true
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_snapshot(
    owner: *const c_void,
    root: i32,
    context: *mut c_void,
    receive: extern "C" fn(*mut c_void, *const u8, usize),
) -> bool {
    let Some(scene) = SURFACES.lock().ok().and_then(|surfaces| {
        surfaces
            .get(&(owner as usize, root))?
            .scene(root, &mut Vec::new())
    }) else {
        return false;
    };
    let Ok(bytes) = serde_json::to_vec(&scene) else {
        return false;
    };
    if bytes.len() > 8 * 1024 * 1024 {
        return false;
    }
    receive(context, bytes.as_ptr(), bytes.len());
    true
}
