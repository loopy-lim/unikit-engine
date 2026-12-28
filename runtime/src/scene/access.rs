use super::{Node, Scene};
use accesskit::{Action, ActionRequest, NodeId, Rect, Role, Toggled, TreeId, TreeInfo, TreeUpdate};
use skia_safe::Matrix;
use unicode_segmentation::UnicodeSegmentation;

impl Node {
    fn access_role(&self) -> Role {
        if self.data.kind == 6 {
            return match self.data.input_flags & 3 {
                1 => Role::MultilineTextInput,
                2 => Role::PasswordInput,
                _ => Role::TextInput,
            };
        }
        match self.role.as_str() {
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
            _ => match self.data.kind {
                2 => Role::Label,
                3 => Role::Window,
                4 => Role::Image,
                5 => Role::ScrollView,
                7 => Role::ProgressIndicator,
                9 => Role::Dialog,
                _ if self.data.tab_stop == 1 => Role::Button,
                _ if self.data.accessibility & 2 != 0 || !self.label.is_empty() => Role::Group,
                _ => Role::GenericContainer,
            },
        }
    }

    fn access_visible(&self) -> bool {
        self.data.kind == 3
            || (self.data.opacity > 0.
                && self.data.screen_hidden == 0
                && self.data.accessibility & 1 == 0)
    }

    fn access_state(&self, node: &mut accesskit::Node) {
        let flags = self.data.accessibility;
        if flags & 4 != 0 {
            node.set_disabled();
        }
        if flags & 8 != 0 {
            node.set_busy();
        }
        if flags & 48 != 0 {
            node.set_selected(flags & 32 != 0);
        }
        if flags & 192 != 0 {
            node.set_expanded(flags & 128 != 0);
        }
        match flags >> 8 {
            1 => node.set_toggled(Toggled::False),
            2 => node.set_toggled(Toggled::True),
            3 => node.set_toggled(Toggled::Mixed),
            _ => (),
        }
    }
}

impl Scene {
    fn access_id(&self, tag: i32) -> NodeId {
        if tag == 1 {
            NodeId(0)
        } else {
            NodeId((self.epoch << 32) | u64::from(self.nodes[&tag].action_id))
        }
    }

    fn access_name(&self, tag: i32) -> String {
        let node = &self.nodes[&tag];
        if !node.access_visible() {
            return String::new();
        }
        if !node.label.is_empty() {
            return node.label.clone();
        }
        if node.data.kind == 2 {
            return node.text.clone();
        }
        node.children
            .iter()
            .map(|&child| self.access_name(child))
            .filter(|name| !name.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn access_node(&self, tag: i32, parent: Matrix, update: &mut TreeUpdate) {
        let source = &self.nodes[&tag];
        let id = self.access_id(tag);
        let role = source.access_role();
        let mut node = accesskit::Node::new(role);
        let l = source.data.layout;
        let mut matrix = if source.data.kind == 9 {
            parent
        } else {
            Matrix::concat(&parent, &source.matrix())
        };
        let rect = matrix.map_rect(skia_safe::Rect::from_wh(l.w, l.h)).0;
        node.set_bounds(Rect::new(
            rect.left.into(),
            rect.top.into(),
            rect.right.into(),
            rect.bottom.into(),
        ));
        source.access_state(&mut node);
        if source.focused {
            update.focus = id;
        }
        let enabled = source.data.accessibility & 4 == 0;
        if enabled && self.can_focus(tag) {
            node.add_action(Action::Focus);
        }
        if role == Role::Window {
            node.set_label("UniKit Desktop");
        } else if role == Role::Label {
            node.set_value(self.access_name(tag));
        } else {
            if !source.label.is_empty()
                || source.data.kind == 2
                || source.data.tab_stop == 1
                || source.data.accessibility & 2 != 0
            {
                node.set_label(self.access_name(tag));
            }
            if source.data.kind == 6 {
                if source.data.input_limit == 0 {
                    node.set_read_only();
                }
                if role == Role::PasswordInput {
                    node.set_value("•".repeat(source.text.graphemes(true).count()));
                } else {
                    node.set_value(source.text.clone());
                }
                node.set_placeholder(source.placeholder.clone());
            } else if !source.value.is_empty() {
                node.set_value(source.value.clone());
            }
        }
        if enabled && source.data.kind == 1 && self.can_focus(tag) {
            node.add_action(Action::Click);
        }
        if tag == 1
            && (self.access_alert(&mut node, &matrix, update)
                || self.access_menu(&mut node, &matrix, update))
        {
            update.nodes.push((id, node));
            return;
        }
        matrix.pre_translate(source.axis(-source.scroll));
        let modal = self.top_modal();
        let children = if tag == 1 && modal.is_some() {
            modal.as_slice()
        } else {
            &source.children
        };
        for &child in children {
            if self.nodes[&child].access_visible()
                && (self.nodes[&child].data.kind != 9 || tag == 1 && modal == Some(child))
            {
                node.push_child(self.access_id(child));
                self.access_node(child, matrix, update);
            }
        }
        update.nodes.push((id, node));
    }

    pub(crate) fn access_tree(&self, scale: f32) -> TreeUpdate {
        let root = self.access_id(1);
        let mut update = TreeUpdate {
            nodes: Vec::new(),
            tree: Some(TreeInfo::new(root)),
            tree_id: TreeId::ROOT,
            focus: root,
        };
        self.access_node(1, Matrix::scale((scale, scale)), &mut update);
        update
    }

    pub(crate) fn access_action(&mut self, request: ActionRequest) -> Result<bool, &'static str> {
        if request.target_tree != TreeId::ROOT {
            return Ok(false);
        }
        if self.has_alert() {
            return self.access_alert_action(request);
        }
        if self.has_menu() {
            return self.access_menu_action(request);
        }
        let Some((&tag, n)) = self
            .nodes
            .iter()
            .find(|&(&tag, _)| self.access_id(tag) == request.target_node)
        else {
            return Ok(false);
        };
        if !self.can_focus(tag) || n.data.accessibility & 4 != 0 {
            return Ok(false);
        }
        let mut ancestor = Some(tag);
        while let Some(current) = ancestor {
            let item = &self.nodes[&current];
            if !item.access_visible() {
                return Ok(false);
            }
            ancestor = item.parent;
        }
        match request.action {
            Action::Focus if self.reveal_target(tag) => {
                self.report_scroll()?;
                self.set_focus(Some(tag))
            }
            Action::Click if self.nodes[&tag].data.kind == 1 => {
                self.view_event(tag, 6)?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }
}
