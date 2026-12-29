use super::*;
use unikit_renderer::input::{ImeInput, InputCommand, InputEvent, Key, KeyInput};

fn integer(v: &Value) -> Option<i32> {
    v.as_i64().and_then(|n| i32::try_from(n).ok())
}

impl Mobile {
    pub(super) fn input_state(&self, result: &mut Value, events: Vec<InputEvent>) {
        result["keyboard"] = json!(self.renderer.focused_input());
        result["secure"] = json!(self.renderer.focused_input_secure());
        if !events.is_empty() {
            result["inputs"] = Value::Array(events.iter().map(InputEvent::to_ipc_json).collect());
        }
    }

    pub(super) fn edit(&mut self, msg: &Value) -> Result<String, String> {
        let mut output = json!({"type":"input","revision":self.revision});
        let renderer = &mut self.renderer;
        let (changed, events) = match msg["type"].as_str() {
            Some("click") => {
                let x = msg["x"].as_f64().ok_or("Missing x")? as f32;
                let y = msg["y"].as_f64().ok_or("Missing y")? as f32;
                let (input, changed, events) = renderer.pointer_down_input(x, y, false)?;
                renderer.pointer_up_input();
                if !input && let Some(tag) = renderer.frame().hit(x, y) {
                    output["type"] = json!("click");
                    output["tag"] = json!(tag);
                }
                (changed, events)
            }
            Some("inputCommand") => {
                let args = &msg["args"];
                let command = match msg["command"].as_str() {
                    Some("focus") => InputCommand::Focus,
                    Some("blur") => InputCommand::Blur,
                    Some("setTextAndSelection") => InputCommand::SetTextAndSelection {
                        event_count: integer(&args[0]).ok_or("Missing event count")?,
                        text: args[1].as_str().map(String::from),
                        start: integer(&args[2]),
                        end: integer(&args[3]),
                    },
                    _ => return Err("Unknown input command".into()),
                };
                renderer.input_command(integer(&msg["tag"]).ok_or("Missing tag")?, command)?
            }
            Some("editor") => {
                let tag = integer(&msg["tag"]).ok_or("Missing editor tag")?;
                if renderer.focused_input() != Some(tag) {
                    return Ok(String::new());
                }
                let value = msg["value"].as_str().ok_or("Missing editor text")?;
                match msg["op"].as_str() {
                    Some("compose") => renderer.ime_input(ImeInput::Preedit {
                        text: value.into(),
                        cursor: None,
                    })?,
                    Some("commit") if !renderer.focused_input_secure() => {
                        renderer.ime_input(ImeInput::Commit(value.into()))?
                    }
                    Some("commit" | "key") => {
                        let key = if msg["op"] == "commit" {
                            Key::Character(value.into())
                        } else {
                            match value {
                                "Backspace" => Key::Backspace,
                                "Enter" => Key::Enter,
                                "Delete" => Key::Delete,
                                "ArrowLeft" => Key::ArrowLeft,
                                "ArrowRight" => Key::ArrowRight,
                                _ => return Err("Unknown editor key".into()),
                            }
                        };
                        let text = (msg["op"] == "commit").then(|| value.to_owned());
                        renderer.key_input(KeyInput {
                            key,
                            text,
                            modifiers: Default::default(),
                        })?
                    }
                    _ => return Err("Unknown editor operation".into()),
                }
            }
            _ => return Err("Unknown input message".into()),
        };
        if changed {
            self.publish();
        }
        self.input_state(&mut output, events);
        Ok(output.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn focus_composition_selection_and_late_keyboard_message() {
        let mut host = Mobile::new(220, 120, None);
        let mut send = |m: Value| {
            let reply = host.handle(&m.to_string()).unwrap();
            if reply.is_empty() {
                Value::Null
            } else {
                serde_json::from_str(&reply).unwrap()
            }
        };
        send(
            json!({"type":"commit","revision":1,"tree":[{"tag":2,"name":"RCTSinglelineTextInputView","props":{"width":200,"height":50},"children":[]}]}),
        );
        assert_eq!(send(json!({"type":"click","x":12,"y":20}))["keyboard"], 2);
        let edit = |op: &str, value: &str| json!({"type":"editor","tag":2,"op":op,"value":value});
        assert!(send(edit("compose", "하"))["inputs"].is_null());
        let output = send(edit("commit", "한글🚆"));
        assert_eq!(output["inputs"][0]["payload"]["text"], "한글🚆");
        assert_eq!(output["inputs"][1]["payload"]["selection"]["start"], 4);
        send(edit("key", "Backspace"));
        assert_eq!(
            send(json!({"type":"inputCommand","command":"blur","tag":2}))["keyboard"],
            Value::Null
        );
        assert!(send(edit("commit", "x")).is_null());
        assert_eq!(host.renderer.input_text(2), Some("한글"));
    }
}
