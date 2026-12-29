use crate::{Event, PROXY, Result, output};
use accesskit::{Action, Live, Node, NodeId, Rect, Role, Toggled, TreeId, TreeInfo, TreeUpdate};
use accesskit_winit::{Adapter, WindowEvent};
use serde_json::{Value, json};
use std::collections::HashMap;
use winit::event_loop::ActiveEventLoop;
use winit::window::Window;

impl From<accesskit_winit::Event> for Event {
    fn from(event: accesskit_winit::Event) -> Self {
        Self::Access(event)
    }
}

pub fn adapter(events: &ActiveEventLoop, window: &Window) -> Option<Adapter> {
    if cfg!(target_os = "linux")
        && (std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none()
            || std::env::var_os("NO_AT_BRIDGE").is_some_and(|v| v == "1"))
    {
        return None;
    }
    Some(Adapter::with_event_loop_proxy(
        events,
        window,
        PROXY.get()?.clone(),
    ))
}

pub fn event(event: WindowEvent) -> Result<()> {
    match event {
        WindowEvent::InitialTreeRequested => output(json!({"type":"access","active":true})),
        WindowEvent::AccessibilityDeactivated => output(json!({"type":"access","active":false})),
        WindowEvent::ActionRequested(action) if action.target_tree == TreeId::ROOT => {
            let name = match action.action {
                Action::Focus => "focus",
                Action::Click => "click",
                _ => return Ok(()),
            };
            output(json!({"type":"access","id":action.target_node.0,"action":name}))
        }
        _ => Ok(()),
    }
}

fn role(name: &str) -> Role {
    match name {
        "text" => Role::Label,
        "button" | "imagebutton" | "togglebutton" => Role::Button,
        "checkbox" => Role::CheckBox,
        "radio" => Role::RadioButton,
        "switch" => Role::Switch,
        "slider" | "adjustable" => Role::Slider,
        "link" => Role::Link,
        "listitem" => Role::ListItem,
        "list" => Role::List,
        "img" | "image" => Role::Image,
        "heading" | "header" => Role::Heading,
        "menu" => Role::Menu,
        "menuitem" => Role::MenuItem,
        "progressbar" => Role::ProgressIndicator,
        "dialog" => Role::Dialog,
        "tab" => Role::Tab,
        "tablist" => Role::TabList,
        "alert" => Role::Alert,
        "input" => Role::TextInput,
        "multiline" => Role::MultilineTextInput,
        "password" => Role::PasswordInput,
        _ => Role::Group,
    }
}

fn announcement(message: &Value) -> Node {
    let mut live = Node::new(Role::Label);
    live.set_live(if message["polite"] == true {
        Live::Polite
    } else {
        Live::Assertive
    });
    live.set_value(message["text"].as_str().unwrap_or_default());
    live
}

pub fn update(message: &Value, scale: f64, title: &str, focus: &mut NodeId) -> TreeUpdate {
    let mut update = TreeUpdate {
        nodes: vec![(NodeId(1), announcement(message))],
        tree: None,
        tree_id: TreeId::ROOT,
        focus: *focus,
    };
    if message["type"] == "announce" {
        return update;
    }
    let mut root = Node::new(Role::Window);
    root.set_label(title);
    root.push_child(NodeId(1));
    update.nodes.push((NodeId(0), root));
    update.tree = Some(TreeInfo::new(NodeId(0)));
    let mut positions = HashMap::from([(0, 1usize)]);
    for item in message["items"].as_array().into_iter().flatten() {
        let Some(id) = item["id"].as_u64() else {
            continue;
        };
        if id < 2 || positions.contains_key(&id) {
            continue;
        }
        let Some(&parent) = item["parent"].as_u64().and_then(|key| positions.get(&key)) else {
            continue;
        };
        let role = role(item["role"].as_str().unwrap_or_default());
        let mut node = Node::new(role);
        let [x, y, w, h] =
            [0, 1, 2, 3].map(|i| item["box"][i].as_f64().unwrap_or_default() * scale);
        node.set_bounds(Rect::new(x, y, x + w, y + h));
        if let Some(name) = item["name"].as_str() {
            if role == Role::Label {
                node.set_value(name);
            } else {
                node.set_label(name);
            }
        }
        if role != Role::PasswordInput
            && let Some(value) = item["value"].as_str()
        {
            node.set_value(value);
        }
        if let Some(hint) = item["hint"].as_str() {
            node.set_description(hint);
        }
        let state = &item["state"];
        if state["busy"] == true {
            node.set_busy();
        }
        if let Some(selected) = state["selected"].as_bool() {
            node.set_selected(selected);
        }
        if let Some(expanded) = state["expanded"].as_bool() {
            node.set_expanded(expanded);
        }
        if let Some(checked) = state["checked"].as_bool() {
            node.set_toggled(if checked {
                Toggled::True
            } else {
                Toggled::False
            });
        } else if state["checked"] == "mixed" {
            node.set_toggled(Toggled::Mixed);
        }
        if item["disabled"] == true {
            node.set_disabled();
        } else {
            if item["click"] == true {
                node.add_action(Action::Click);
            }
            if item["click"] == true
                || matches!(
                    role,
                    Role::TextInput | Role::PasswordInput | Role::MultilineTextInput
                )
            {
                node.add_action(Action::Focus);
            }
        }
        update.nodes[parent].1.push_child(NodeId(id));
        positions.insert(id, update.nodes.len());
        update.nodes.push((NodeId(id), node));
    }
    *focus = NodeId(
        message["focus"]
            .as_u64()
            .filter(|id| positions.contains_key(id))
            .unwrap_or(0),
    );
    update.focus = *focus;
    update
}
