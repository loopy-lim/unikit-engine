use super::*;
use unikit_network::{ClientSession, drain, handle};

#[unsafe(no_mangle)]
extern "C" fn fb_http_ready() -> i32 {
    0
}

impl Mobile {
    pub(super) fn network_message(&mut self, m: &Value) -> String {
        reply(&mut self.network, self.assets.as_deref(), m)
    }
}

fn reply(
    network: &mut Option<ClientSession>,
    assets: Option<&std::path::Path>,
    m: &Value,
) -> String {
    let mut events = Vec::new();
    if network.is_none() && m["op"] != "poll" {
        *network = ClientSession::open();
    }
    if let Some(session) = network {
        if m["op"] != "poll"
            && let Some(reply) = handle(session, m, assets)
        {
            events.push(reply);
        }
        drain(session, |event| events.push(event));
    } else if m["op"] != "poll" {
        events.push(json!({"id":m["id"],"kind":"error"}));
    }
    json!({"type":"network","poll":m["op"] == "poll","events":events}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mobile_transport_refuses_cleartext_and_invalid_assets_and_is_lazy() {
        let mut network = None;
        reply(&mut network, None, &json!({"op":"poll"}));
        assert!(network.is_none());
        for request in [
            json!({"op":"request","method":"GET","url":"http://example.com/","id":1,"headers":{}}),
            json!({"op":"connect","url":"ws://example.com/","id":2,"headers":{}}),
            json!({"op":"request","method":"POST","url":"https://example.com/","id":3,"headers":{},"parts":[{"asset":"file:///etc/passwd"}]}),
        ] {
            let response: Value =
                serde_json::from_str(&reply(&mut network, None, &request)).unwrap();
            assert_eq!(
                response["events"],
                json!([{"kind":"error","id":request["id"]}])
            );
        }
    }
}
