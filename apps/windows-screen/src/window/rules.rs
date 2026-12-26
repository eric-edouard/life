//! Pure URL, loopback-origin, and WebView2 runtime version rules for `life-window`.

use std::cmp::Ordering;

/// Parsed loopback URL validated before loading into WebView2.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopbackUrl {
    pub port: u16,
    pub raw: String,
}

/// Validates that `input` is a single-line HTTP loopback URL (`http://127.0.0.1:<port>/...` or `http://localhost:<port>/...`).
pub fn parse_loopback_url(input: &str) -> Option<LoopbackUrl> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return None;
    }
    let rest = trimmed.strip_prefix("http://")?;
    let host_port = rest.split(['/', '?', '#']).next()?;
    let (host, port_str) = host_port.rsplit_once(':')?;
    if !host.eq_ignore_ascii_case("127.0.0.1") && !host.eq_ignore_ascii_case("localhost") {
        return None;
    }
    let port: u16 = port_str.parse().ok()?;
    if port == 0 {
        return None;
    }
    Some(LoopbackUrl { port, raw: trimmed.to_string() })
}

/// True only when `url` targets HTTP loopback (`127.0.0.1` or `localhost`) on the exact `port`.
pub fn is_same_loopback_origin(url: &str, port: u16) -> bool {
    parse_loopback_url(url).is_some_and(|parsed| parsed.port == port)
}

/// True for external web URLs (`https://` or `http://`) that should open in the user's default browser.
pub fn is_external_web_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.chars().any(|c| c.is_control()) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

/// Compares dotted numeric version folder names (e.g. `132.0.2957.127` vs `131.0.2903.99`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn compare_version_dirs(a: &str, b: &str) -> Ordering {
    let parse = |s: &str| -> Option<Vec<u64>> { s.split('.').map(|part| part.parse::<u64>().ok()).collect() };
    match (parse(a), parse(b)) {
        (Some(va), Some(vb)) => va.cmp(&vb),
        (Some(_), None) => Ordering::Greater,
        (None, Some(_)) => Ordering::Less,
        (None, None) => a.cmp(b),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_loopback_overview_urls_and_rejects_everything_else() {
        let ok = parse_loopback_url("http://127.0.0.1:4193/overview#secret-key").expect("valid loopback");
        assert_eq!(ok.port, 4193);
        assert!(is_same_loopback_origin("http://127.0.0.1:4193/overview.js", 4193));
        assert!(is_same_loopback_origin("http://localhost:4193/#key&step=backup", 4193));
        assert!(!is_same_loopback_origin("http://127.0.0.1:9999/overview", 4193));
        assert!(!is_same_loopback_origin("https://example.com/overview", 4193));
        assert!(parse_loopback_url("https://127.0.0.1:4193/overview").is_none());
        assert!(parse_loopback_url("http://example.com:4193/overview").is_none());
        assert!(parse_loopback_url("http://127.0.0.1:0/overview").is_none());
        assert!(parse_loopback_url("http://127.0.0.1:4193/overview\nhttp://example.com").is_none());
        assert!(parse_loopback_url("file:///C:/Windows/win.ini").is_none());
    }

    #[test]
    fn identifies_external_web_links_safely() {
        assert!(is_external_web_url("https://docs.example.com/help"));
        assert!(is_external_web_url("http://example.com"));
        assert!(!is_external_web_url("file:///C:/secret.txt"));
        assert!(!is_external_web_url("javascript:alert(1)"));
        assert!(!is_external_web_url("https://example.com\r\n"));
    }

    #[test]
    fn orders_edge_webview_version_directories_numerically() {
        let mut versions = vec!["131.0.2903.99", "132.0.2957.127", "99.0.1150.30", "notes"];
        versions.sort_by(|a, b| compare_version_dirs(a, b));
        assert_eq!(versions, vec!["notes", "99.0.1150.30", "131.0.2903.99", "132.0.2957.127"]);
    }
}
