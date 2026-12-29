use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::path::Path;
pub use unikit_engine_network::ClientSession;
use unikit_engine_network::Command;

fn multipart(parts: &[Value], root: Option<&Path>) -> Option<String> {
    let mut data = Vec::new();
    for part in parts {
        let remaining = (1024_usize * 1024).checked_sub(data.len())?;
        let bytes = match part.as_str() {
            Some(encoded) => STANDARD.decode(encoded).ok()?,
            None => unikit_assets::read_asset(root?, part["asset"].as_str()?, remaining)?,
        };
        if bytes.len() > remaining {
            return None;
        }
        data.extend(bytes);
    }
    Some(STANDARD.encode(data))
}

fn begin(session: &mut ClientSession, id: u32, m: &Value, root: Option<&Path>) -> Option<bool> {
    let form;
    let body = if let Some(parts) = m["parts"].as_array() {
        form = multipart(parts, root)?;
        form.as_str()
    } else {
        m["body"].as_str().unwrap_or_default()
    };
    let headers = m["headers"]
        .as_object()?
        .iter()
        .map(|(k, v)| Some((k.as_str(), v.as_str()?)))
        .collect::<Option<_>>()?;
    let protocols = m["protocols"]
        .as_array()
        .into_iter()
        .flatten()
        .map(Value::as_str)
        .collect::<Option<_>>()?;
    Some(
        session.begin(
            Command {
                id,
                url: m["url"].as_str()?,
                headers,
                protocols,
                method: m["method"].as_str().unwrap_or_default(),
                body,
                base64: m["base64"] == true,
                timeout: m["timeout"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .unwrap_or_default(),
                incremental: m["incremental"] == true,
                binary: m["binary"] == true,
                credentials: m["credentials"] == true,
            },
            m["op"] == "connect",
        ),
    )
}

pub fn handle(session: &mut ClientSession, m: &Value, root: Option<&Path>) -> Option<Value> {
    let id = u32::try_from(m["id"].as_u64()?).ok()?;
    let op = m["op"].as_str()?;
    let body = m["body"].as_str().unwrap_or_default();
    let ok = match op {
        _ if !m["body"].is_null() && !m["body"].is_string() => false,
        "abort" => {
            session.abort(id);
            return None;
        }
        "clear" => {
            return Some(json!({"id":id,"kind":"cleared","changed":session.clear_cookies()}));
        }
        "request" | "connect" => begin(session, id, m, root).unwrap_or(false),
        "close" => m["code"]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .is_some_and(|code| session.write(id, op, body, code)),
        _ => session.write(id, op, body, 0),
    };
    if !ok {
        session.abort(id);
        return Some(json!({"id":id,"kind":"error"}));
    }
    None
}

pub fn drain(session: &mut ClientSession, mut receive: impl FnMut(Value)) {
    session.drain(|e| {
        receive(
            json!({"id":e.id, "kind":e.kind, "status":e.status, "headers":e.headers,
            "loaded":e.loaded, "total":e.total, "text":e.text}),
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[unsafe(no_mangle)]
    extern "C" fn fb_http_ready() -> i32 {
        0
    }

    #[test]
    fn rejects_malformed_multipart_before_sending() {
        let mut session = ClientSession::open().unwrap();
        let request = json!({
            "id": 7, "op": "request", "method": "POST", "headers": {},
            "url": "https://example.invalid/", "parts": ["not base64!"]
        });
        assert_eq!(
            handle(&mut session, &request, None),
            Some(json!({"id": 7, "kind": "error"}))
        );
    }
}
