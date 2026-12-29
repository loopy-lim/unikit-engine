use super::{HeaderMap, HeaderName, HeaderValue, Url, header};
use cookie_store::{Cookie, CookieDomain};
use std::sync::{Arc, Mutex, MutexGuard};

const MAX_COOKIES: usize = 128;
const MAX_COOKIE: usize = 4096;
const MAX_HEADER: usize = 8192;

#[derive(Clone, Default)]
pub(super) struct Jar(Arc<Mutex<Vec<Cookie<'static>>>>);

impl Jar {
    fn live(&self) -> MutexGuard<'_, Vec<Cookie<'static>>> {
        let mut entries = self.0.lock().unwrap_or_else(|e| e.into_inner());
        entries.retain(|cookie| !cookie.is_expired());
        entries
    }

    pub(super) fn clear(&self) -> bool {
        let mut entries = self.live();
        let changed = !entries.is_empty();
        entries.clear();
        changed
    }

    pub(super) fn store(&self, url: &Url, headers: &HeaderMap) {
        let mut entries = self.live();
        for value in headers.get_all(header::SET_COOKIE) {
            let Some(cookie) = parse(url, value) else {
                continue;
            };
            let existing = entries.iter().position(|old| {
                old.name() == cookie.name()
                    && old.domain.as_cow() == cookie.domain.as_cow()
                    && *old.path == *cookie.path
            });
            if let Some(index) = existing {
                if url.scheme() != "https" && entries[index].secure() == Some(true) {
                    continue;
                }
                if cookie.is_expired() {
                    entries.remove(index);
                } else {
                    entries[index] = cookie.into_owned();
                }
            } else if !cookie.is_expired() {
                if entries.len() == MAX_COOKIES {
                    entries.remove(0);
                }
                entries.push(cookie.into_owned());
            }
        }
    }

    pub(super) fn header(&self, url: &Url) -> Option<HeaderValue> {
        let entries = self.live();
        let mut matching: Vec<_> = entries
            .iter()
            .filter(|cookie| {
                (url.scheme() == "https" || cookie.secure() != Some(true)) && cookie.matches(url)
            })
            .collect();
        matching.sort_by_key(|cookie| std::cmp::Reverse(cookie.path.len()));
        let mut text = String::new();
        for cookie in matching {
            let pair = cookie.stripped().to_string();
            if text.len() + 2 + pair.len() > MAX_HEADER {
                break;
            }
            if !text.is_empty() {
                text.push_str("; ");
            }
            text.push_str(&pair);
        }
        if text.is_empty() {
            return None;
        }
        let mut header = HeaderValue::from_str(&text).ok()?;
        header.set_sensitive(true);
        Some(header)
    }
}

fn parse<'a>(url: &Url, value: &'a HeaderValue) -> Option<Cookie<'a>> {
    let raw = value.to_str().ok()?;
    if raw.len() > MAX_COOKIE || raw.contains('\t') {
        return None;
    }
    let cookie = Cookie::parse(raw, url).ok()?;
    HeaderName::from_bytes(cookie.name().as_bytes()).ok()?;
    if let CookieDomain::Suffix(domain) = &cookie.domain
        && (url.domain().is_none() || psl::domain_str(domain).is_none())
    {
        return None;
    }
    let secure = cookie.secure() == Some(true);
    let name = cookie.name().to_ascii_lowercase();
    if (secure && url.scheme() != "https")
        || (name.starts_with("__secure-") && !secure)
        || (name.starts_with("__host-")
            && (!secure || cookie.domain().is_some() || cookie.path() != Some("/")))
    {
        return None;
    }
    Some(cookie)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[unsafe(no_mangle)]
    extern "C" fn fb_http_ready() -> i32 {
        0
    }

    fn store(jar: &Jar, origin: &str, values: &[&str]) {
        let mut headers = HeaderMap::new();
        for value in values {
            headers.append(header::SET_COOKIE, HeaderValue::from_str(value).unwrap());
        }
        jar.store(&Url::parse(origin).unwrap(), &headers);
    }

    fn sent(jar: &Jar, url: &str) -> String {
        jar.header(&Url::parse(url).unwrap())
            .map(|v| {
                assert!(v.is_sensitive());
                v.to_str().unwrap().to_owned()
            })
            .unwrap_or_default()
    }

    #[test]
    fn scope_and_public_suffixes() {
        let jar = Jar::default();
        store(
            &jar,
            "https://a.example.co.uk/api/login",
            &[
                "sid=host; HttpOnly",
                "sid=shared; Domain=.example.co.uk; Path=/; Secure",
                "bad=1; Domain=co.uk",
                "bad=2; Domain=other.co.uk",
                "bad=3; Domain=ample.co.uk",
                "__Host-bad=4; Secure",
                "__Secure-bad=5",
            ],
        );
        store(
            &jar,
            "https://user.github.io/",
            &["bad=6; Domain=github.io"],
        );
        assert_eq!(
            sent(&jar, "https://a.example.co.uk/api/items"),
            "sid=host; sid=shared"
        );
        assert_eq!(sent(&jar, "https://a.example.co.uk/apix"), "sid=shared");
        assert_eq!(sent(&jar, "https://b.example.co.uk/api"), "sid=shared");
        assert_eq!(sent(&jar, "https://user.github.io/"), "");
        assert_eq!(sent(&jar, "https://notexample.co.uk/"), "");
        assert_eq!(jar.live().len(), 2);
    }

    #[test]
    fn secure_even_on_loopback_and_expiry() {
        let jar = Jar::default();
        let tls = "https://127.0.0.1/";
        let http = "http://127.0.0.1/";
        store(&jar, tls, &["token=secret; Secure", "sid=first"]);
        store(
            &jar,
            http,
            &["token=overwrite", "bad=1; Secure", "sid=second; Path=/"],
        );
        assert_eq!(sent(&jar, http), "sid=second");
        assert_eq!(sent(&jar, tls), "token=secret; sid=second");
        store(
            &jar,
            tls,
            &[
                "token=x; Max-Age=0",
                "sid=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
            ],
        );
        assert!(!jar.clear());
        store(
            &jar,
            tls,
            &["sid=ok; Max-Age=600; Expires=Thu, 01 Jan 1970 00:00:00 GMT"],
        );
        assert_eq!(sent(&jar, tls), "sid=ok");
        store(&jar, tls, &["sid=gone; Max-Age=-1"]);
        assert!(!jar.clear());
    }

    #[test]
    fn bounded_storage_and_header() {
        let jar = Jar::default();
        let url = "https://example.org/";
        store(&jar, url, &[&format!("large={}", "x".repeat(MAX_COOKIE))]);
        assert!(!jar.clear());
        for i in 0..=MAX_COOKIES {
            store(&jar, url, &[&format!("k{i}={}", "v".repeat(100))]);
        }
        assert_eq!(jar.live().len(), MAX_COOKIES);
        let header = sent(&jar, url);
        assert!(header.starts_with("k1="));
        assert!(header.len() <= MAX_HEADER);
    }

    #[test]
    fn credentials_and_clear_over_http() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        PORT.set(Some(port)).unwrap();
        let url = format!("http://127.0.0.1:{port}/");
        let worker = std::thread::spawn(move || {
            let mut received = Vec::new();
            for value in ["first", "ignored", "last"] {
                let (mut stream, _) = server.accept().unwrap();
                let lines = BufReader::new(&stream)
                    .lines()
                    .map(Result::unwrap)
                    .take_while(|line| !line.is_empty());
                received.push(
                    lines
                        .filter(|line| line.to_ascii_lowercase().starts_with("cookie:"))
                        .collect::<Vec<_>>(),
                );
                write!(stream, "HTTP/1.1 200 OK\r\nSet-Cookie: sid={value}; HttpOnly\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
            }
            received
        });
        let explicit = Header {
            name: Bytes::view(b"Cookie"),
            value: Bytes::view(b"sid=unsafe"),
        };
        let mut request = Request {
            method: Bytes::view(b"GET"),
            url: Bytes::view(url.as_bytes()),
            body: Bytes::view(b""),
            headers: &explicit,
            count: 1,
            id: 1,
            timeout_ms: 3000,
            incremental: 0,
            binary: 0,
            body_base64: 0,
        };
        let client = fb_http_open();
        assert!(!client.is_null());
        unsafe {
            assert_eq!(fb_http_start_with_credentials(client, &request, 1), 1);
            request.count = 0;
            assert_eq!(fb_http_start_with_credentials(client, &request, 2), 1);
            for credentials in [1, 0, 1] {
                assert_eq!(
                    fb_http_start_with_credentials(client, &request, credentials),
                    0
                );
                let mut job = (*client).jobs.remove(&1).unwrap();
                let response = job.queue.blocking_recv().unwrap();
                assert!(matches!(response.kind, Kind::Headers));
                assert!(!response.headers.contains_key(header::SET_COOKIE));
                assert!(matches!(
                    job.queue.blocking_recv().unwrap().kind,
                    Kind::Data
                ));
                assert!(matches!(
                    job.queue.blocking_recv().unwrap().kind,
                    Kind::Done
                ));
            }
            let other = fb_http_open();
            assert!(!other.is_null());
            assert_eq!(fb_http_clear_cookies(other), 0);
            fb_http_close(other);
            assert_eq!(fb_http_clear_cookies(client), 1);
            assert_eq!(fb_http_clear_cookies(client), 0);
            fb_http_close(client);
        }
        let seen = worker.join().unwrap();
        assert!(seen[0].is_empty() && seen[1].is_empty());
        assert_eq!(seen[2], ["cookie: sid=first"]);
    }
}
