use accesskit::{Action, Live, Node, NodeId, Rect, Role, Toggled, TreeId, TreeInfo, TreeUpdate};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

fn role(name: &str) -> Role {
    match name {
        "Button" => Role::Button,
        "CheckBox" => Role::CheckBox,
        "RadioButton" => Role::RadioButton,
        "Switch" => Role::Switch,
        "Slider" => Role::Slider,
        "Link" => Role::Link,
        "ListItem" => Role::ListItem,
        "List" => Role::List,
        "Image" => Role::Image,
        "Heading" => Role::Heading,
        "Menu" => Role::Menu,
        "MenuItem" => Role::MenuItem,
        "ProgressIndicator" => Role::ProgressIndicator,
        "Dialog" => Role::Dialog,
        "Tab" => Role::Tab,
        "TabList" => Role::TabList,
        "Alert" => Role::Alert,
        "Label" => Role::Label,
        "Window" => Role::Window,
        "ScrollView" => Role::ScrollView,
        "MultilineTextInput" => Role::MultilineTextInput,
        "PasswordInput" => Role::PasswordInput,
        "TextInput" => Role::TextInput,
        "Group" => Role::Group,
        _ => Role::GenericContainer,
    }
}

fn toggled(value: &Value) -> Option<Toggled> {
    match value {
        Value::Bool(false) => Some(Toggled::False),
        Value::Bool(true) => Some(Toggled::True),
        Value::String(text) if text == "mixed" => Some(Toggled::Mixed),
        _ => None,
    }
}

fn bounds(value: &Value) -> Option<Rect> {
    let [x, y, width, height]: [f64; 4] = serde_json::from_value(value.clone()).ok()?;
    Some(Rect { x0: x, y0: y, x1: x + width, y1: y + height })
}

fn text<'a>(entry: &'a Value, key: &str) -> Option<&'a str> {
    entry.get(key)?.as_str().filter(|text| !text.is_empty())
}

fn flag(entry: &Value, key: &str) -> Option<bool> {
    Some(entry.get(key)?.as_bool()?)
}

fn node(entry: &Value) -> Option<Node> {
    let mut node = Node::new(role(entry.get("role")?.as_str()?));
    node.set_bounds(bounds(entry.get("bounds")?)?);
    if let Some(label) = text(entry, "name") {
        node.set_label(label);
    }
    if let Some(value) = text(entry, "value") {
        node.set_value(value);
    }
    if flag(entry, "disabled")? {
        node.set_disabled();
    }
    if flag(entry, "busy")? {
        node.set_busy();
    }
    if let Some(selected) = entry.get("selected").and_then(Value::as_bool) {
        node.set_selected(selected);
    }
    if let Some(expanded) = entry.get("expanded").and_then(Value::as_bool) {
        node.set_expanded(expanded);
    }
    if let Some(toggled) = entry.get("toggled").and_then(toggled) {
        node.set_toggled(toggled);
    }
    if flag(entry, "focusable")? {
        node.add_action(Action::Focus);
    }
    if flag(entry, "clickable")? {
        node.add_action(Action::Click);
    }
    if entry.get("readOnly").and_then(Value::as_bool) == Some(true) {
        node.set_read_only();
    }
    if let Some(placeholder) = text(entry, "placeholder") {
        node.set_placeholder(placeholder);
    }
    match entry.get("live") {
        Some(Value::Bool(true)) => node.set_live(Live::Polite),
        Some(Value::String(mode)) if mode == "polite" => node.set_live(Live::Polite),
        Some(Value::String(mode)) if mode == "assertive" => node.set_live(Live::Assertive),
        Some(Value::Bool(false)) | Some(Value::String(_)) | None => {}
        _ => return None,
    }
    for child in entry.get("children")?.as_array()? {
        node.push_child(NodeId(child.as_u64()?));
    }
    Some(node)
}

pub(super) fn empty() -> TreeUpdate {
    let root = NodeId(1);
    TreeUpdate { nodes: vec![(root, Node::new(Role::Window))], tree: Some(TreeInfo::new(root)), tree_id: TreeId::ROOT, focus: root }
}

pub(super) fn tree(json: &[u8]) -> Option<TreeUpdate> {
    let root: Value = serde_json::from_slice(json).ok()?;
    let root_id = NodeId(root.get("rootId")?.as_u64()?);
    let focused_id = NodeId(root.get("focusedId")?.as_u64()?);
    let mut nodes: Vec<(NodeId, Node)> = Vec::new();
    for entry in root.get("nodes")?.as_array()? {
        nodes.push((NodeId(entry.get("id")?.as_u64()?), node(entry)?));
    }
    let index: HashMap<NodeId, usize> =
        nodes.iter().enumerate().map(|(i, (id, _))| (*id, i)).collect();
    if index.len() != nodes.len() || !index.contains_key(&root_id) {
        return None;
    }
    let mut parent: HashMap<NodeId, NodeId> = HashMap::with_capacity(nodes.len());
    for (id, node) in &nodes {
        for child in node.children() {
            if *child == root_id || !index.contains_key(child) || parent.insert(*child, *id).is_some() {
                return None;
            }
        }
    }
    let mut reachable: HashSet<NodeId> = HashSet::with_capacity(nodes.len());
    let mut stack = vec![root_id];
    while let Some(id) = stack.pop() {
        if !reachable.insert(id) {
            return None;
        }
        stack.extend(nodes[index[&id]].1.children().iter().copied());
    }
    nodes.retain(|(id, _)| reachable.contains(id));
    Some(TreeUpdate {
        nodes,
        tree: Some(TreeInfo::new(root_id)),
        tree_id: TreeId::ROOT,
        focus: if reachable.contains(&focused_id) { focused_id } else { root_id },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TREE: &str = r#"{"epoch":7,"focusedId":3,"rootId":1,"nodes":[
      {"id":1,"tag":1,"role":"Window","name":"UniKit Engine","value":"","bounds":[0,0,800,600],"children":[2,3],
       "disabled":false,"busy":false,"focusable":false,"clickable":false,"live":false},
      {"id":2,"tag":2,"role":"Button","name":"Save","value":"","bounds":[10,20,100,40],"children":[4],
       "disabled":true,"busy":true,"focusable":true,"clickable":true,"live":false},
      {"id":3,"tag":3,"role":"TextInput","name":"","value":"hello","bounds":[1,2,3,4],"children":[],
       "disabled":false,"busy":false,"selected":true,"expanded":false,"toggled":"mixed","focusable":true,"clickable":false,"live":true},
      {"id":4,"tag":4,"role":"Unknown","name":"","value":"","bounds":[0,0,1,1],"children":[],"disabled":false,"busy":false,
       "focusable":false,"clickable":false,"live":false}
    ]}"#;

    #[test]
    fn json_tree_maps_to_an_accesskit_update() {
        let update = tree(TREE.as_bytes()).unwrap();
        assert_eq!(update.tree.as_ref().map(|tree| tree.root), Some(NodeId(1)));
        assert_eq!(update.focus.0, 3);
        assert_eq!(update.tree_id, TreeId::ROOT);
        let nodes: Vec<_> = update.nodes.iter().map(|(id, _)| id.0).collect();
        assert_eq!(nodes, [1, 2, 3, 4]);
        let (_, window) = &update.nodes[0];
        assert_eq!(window.role(), Role::Window);
        assert_eq!(window.label(), Some("UniKit Engine"));
        assert_eq!(window.bounds(), Some(Rect { x0: 0., y0: 0., x1: 800., y1: 600. }));
        let (_, button) = &update.nodes[1];
        assert_eq!(button.role(), Role::Button);
        assert!(button.is_disabled() && button.is_busy());
        assert_eq!(button.bounds(), Some(Rect { x0: 10., y0: 20., x1: 110., y1: 60. }));
        assert!(button.supports_action(Action::Focus) && button.supports_action(Action::Click));
        assert_eq!(button.children(), [NodeId(4)].as_slice());
        let (_, input) = &update.nodes[2];
        assert_eq!(input.role(), Role::TextInput);
        assert_eq!(input.value(), Some("hello"));
        assert_eq!(input.is_selected(), Some(true));
        assert_eq!(input.is_expanded(), Some(false));
        assert_eq!(input.toggled(), Some(Toggled::Mixed));
        assert_eq!(input.live(), Some(Live::Polite));
        assert!(!input.supports_action(Action::Click));
        let (_, unknown) = &update.nodes[3];
        assert_eq!(unknown.role(), Role::GenericContainer);
        assert!(!unknown.supports_action(Action::Focus));
        assert_eq!(window.children(), [NodeId(2), NodeId(3)].as_slice());
    }

    fn node(id: u64, children: &str) -> String {
        format!(
            r#"{{"id":{id},"role":"Button","bounds":[0,0,1,1],"children":[{children}],"disabled":false,"busy":false,"focusable":false,"clickable":false,"live":false}}"#
        )
    }

    fn graph(root: &str, focused: &str, nodes: &[String]) -> Option<TreeUpdate> {
        tree(format!(r#"{{"rootId":{root},"focusedId":{focused},"nodes":[{}]}}"#, nodes.join(",")).as_bytes())
    }

    fn ids(update: Option<TreeUpdate>) -> Option<(Vec<u64>, u64)> {
        update.map(|update| (update.nodes.iter().map(|(id, _)| id.0).collect(), update.focus.0))
    }

    #[test]
    fn malformed_trees_are_rejected_instead_of_panicking() {
        assert!(tree(b"").is_none());
        assert!(tree(b"{").is_none());
        assert!(tree(br#"{"nodes":[]}"#).is_none());
        assert!(tree(br#"{"rootId":1,"focusedId":1,"nodes":[]}"#).is_none());
        assert!(tree(br#"{"rootId":1,"focusedId":1,"nodes":[{"id":1}]}"#).is_none());
        assert!(tree(br#"{"rootId":1,"focusedId":1,"nodes":[{"id":1,"role":"Button","bounds":"bad"}]}"#).is_none());
        assert!(tree(TREE.replace("\"focusable\":true", "\"focusable\":\"yes\"").as_bytes()).is_none());
        assert!(graph("9", "1", &[node(1, "")]).is_none());
        assert!(graph("1", "1", &[node(1, ""), node(1, "")]).is_none());
    }

    #[test]
    fn broken_parent_links_are_rejected_instead_of_panicking() {
        assert_eq!(ids(graph("1", "2", &[node(1, "2"), node(2, "")])), Some((vec![1, 2], 2)));
        assert!(graph("1", "1", &[node(1, "3"), node(2, "")]).is_none());
        assert!(graph("1", "1", &[node(1, "2, 2"), node(2, "")]).is_none());
        assert!(graph("1", "1", &[node(1, "2"), node(2, ""), node(3, "2")]).is_none());
        assert!(graph("1", "1", &[node(1, "2"), node(2, "1")]).is_none());
        assert!(graph("1", "1", &[node(1, "2"), node(2, "3"), node(3, "2")]).is_none());
        assert!(graph("1", "1", &[node(1, "2"), node(2, "2")]).is_none());
    }

    #[test]
    fn unreachable_nodes_are_dropped_and_focus_falls_back_to_the_root() {
        assert_eq!(ids(graph("1", "1", &[node(1, ""), node(2, "3"), node(3, "2")])), Some((vec![1], 1)));
        assert_eq!(ids(graph("1", "7", &[node(1, "2"), node(2, ""), node(3, "")])), Some((vec![1, 2], 1)));
        assert_eq!(ids(graph("1", "2", &[node(2, ""), node(1, "2")])), Some((vec![2, 1], 2)));
    }

    #[test]
    fn an_empty_scene_still_publishes_a_root_window() {
        let fallback = empty();
        assert_eq!((fallback.tree.as_ref().map(|tree| tree.root), fallback.focus, fallback.tree_id), (Some(NodeId(1)), NodeId(1), TreeId::ROOT));
        let [(id, node)] = &fallback.nodes[..] else { panic!() };
        assert_eq!((*id, node.role()), (NodeId(1), Role::Window));
    }

    #[test]
    fn readonly_placeholder_and_assertive_live_region_map_cleanly() {
        let raw = r#"{"rootId":1,"focusedId":2,"nodes":[
          {"id":1,"role":"Window","bounds":[0,0,800,600],"children":[2],"disabled":false,"busy":false,"focusable":false,"clickable":false,"live":false},
          {"id":2,"role":"TextInput","name":"Email","value":"","placeholder":"you@example.com","readOnly":true,"bounds":[0,0,200,40],"children":[],"disabled":false,"busy":false,"focusable":false,"clickable":false,"live":"assertive"}
        ]}"#;
        let update = tree(raw.as_bytes()).unwrap();
        let (_, input) = &update.nodes[1];
        assert!(input.is_read_only());
        assert_eq!(input.placeholder(), Some("you@example.com"));
        assert_eq!(input.live(), Some(Live::Assertive));
    }
}
