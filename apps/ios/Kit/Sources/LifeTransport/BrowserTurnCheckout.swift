import Foundation

extension BrowserTurn {
    /// One sanitized guest cookie exported by `POST /browser-turn/handoff` for Tier 2 in-app checkout.
    /// Host-only cookies carry no leading `.` in `domain`; domain cookies carry a leading `.`.
    /// `description` never includes the cookie value.
    public struct Cookie: Decodable, Sendable, Equatable, CustomStringConvertible {
        public let name: String
        public let value: String
        public let domain: String
        public let path: String
        public let expires: Double?
        public let httpOnly: Bool?
        public let secure: Bool?
        public let sameSite: String?

        public var description: String { "BrowserTurn.Cookie(\(name)@\(domain)\(path))" }

        public init(
            name: String, value: String, domain: String, path: String,
            expires: Double? = nil, httpOnly: Bool? = nil, secure: Bool? = nil, sameSite: String? = nil
        ) {
            self.name = name
            self.value = value
            self.domain = domain
            self.path = path
            self.expires = expires
            self.httpOnly = httpOnly
            self.secure = secure
            self.sameSite = sameSite
        }
    }

    /// Response from `POST /browser-turn/handoff`: the checkout page's current public `https:` URL, host, and guest
    /// cookies to seed an isolated non-persistent `WKWebView`.
    public struct Handoff: Decodable, Sendable, Equatable {
        public let url: String
        public let host: String
        public let cookies: [Cookie]

        public init(url: String, host: String, cookies: [Cookie]) {
            (self.url, self.host, self.cookies) = (url, host, cookies)
        }
    }

    /// Pure URL and cookie policy for Tier 2 clean in-app checkout (`CheckoutWebViewPage`).
    /// Accepts only public `https:` domains (never loopback, private/local suffixes, IP literals, or credentials) and
    /// maps handed-off guest cookies to `HTTPCookie` preserving host-only vs domain scoping.
    public enum CheckoutPolicy {
        public static let maxURLCharacters = 2048

        private static let blockedSuffixes: [String] = [
            "localhost",
            "local",
            "internal",
            "arpa",
            "localdomain",
        ]

        /// Validates a raw URL string as a public `https:` address with no credentials, IP literal, or local host.
        public static func publicHTTPSURL(_ raw: String) -> URL? {
            guard !raw.isEmpty, raw.count <= maxURLCharacters,
                raw.trimmingCharacters(in: .whitespacesAndNewlines) == raw,
                !hasControlCharacters(raw),
                let url = URL(string: raw)
            else { return nil }
            return publicHTTPSURL(url)
        }

        /// Validates `url` as a public `https:` address with no credentials, IP literal, or local host.
        public static func publicHTTPSURL(_ url: URL) -> URL? {
            let raw = url.absoluteString
            guard !raw.isEmpty, raw.count <= maxURLCharacters, !hasControlCharacters(raw),
                let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
                components.scheme?.lowercased() == "https",
                components.user == nil, components.password == nil,
                // Require valid IDNA, then check the DNS spelling without turning Punycode into percent escapes.
                components.host?.isEmpty == false,
                let encodedHost = components.encodedHost, isPublicDomain(encodedHost)
            else { return nil }
            return url
        }

        /// Returns whether `rawHost` is a public DNS domain name (rejecting loopback, `.local`/`.internal`/`.arpa`,
        /// IPv4/IPv6 literals, empty/single labels, and percent-encoded or control characters).
        public static func isPublicDomain(_ rawHost: String) -> Bool {
            guard !rawHost.isEmpty, !hasControlCharacters(rawHost),
                !rawHost.contains(where: {
                    $0.isWhitespace || $0 == "%" || $0 == ":" || $0 == "[" || $0 == "]" || $0 == "@"
                })
            else { return false }
            let trimmed = rawHost.hasSuffix(".") ? String(rawHost.dropLast()) : rawHost
            let host = trimmed.lowercased()
            guard !host.isEmpty, !host.hasPrefix("."), !host.hasSuffix("."), host.contains(".") else { return false }
            for suffix in blockedSuffixes where host == suffix || host.hasSuffix(".\(suffix)") {
                return false
            }
            let labels = host.split(separator: ".", omittingEmptySubsequences: false)
            guard labels.count >= 2 else { return false }
            for label in labels {
                guard !label.isEmpty, label.count <= 63,
                    !label.hasPrefix("-"), !label.hasSuffix("-"),
                    label.unicodeScalars.allSatisfy(isDomainScalar)
                else { return false }
            }
            guard let tld = labels.last else { return false }
            let isAlphaTLD = tld.count >= 2 && tld.unicodeScalars.allSatisfy(isASCIILowercaseLetter)
            let isPunycodeTLD = tld.hasPrefix("xn--") && tld.count > 4
            return isAlphaTLD || isPunycodeTLD
        }

        /// Builds `HTTPCookie` properties for `cookie`, or `nil` when any attribute fails validation.
        /// Host-only cookies (no leading `.`) use `.originURL` (`https://<host>`) and omit `.domain`.
        /// Domain cookies (leading `.`) set `.domain` with the leading `.`.
        public static func cookieProperties(for cookie: Cookie) -> [HTTPCookiePropertyKey: Any]? {
            guard !cookie.name.isEmpty,
                !hasControlCharacters(cookie.name),
                !cookie.name.contains(where: { $0.isWhitespace || $0 == ";" || $0 == "=" }),
                !hasControlCharacters(cookie.value),
                !cookie.value.contains(";"),
                cookie.path.hasPrefix("/"),
                !hasControlCharacters(cookie.path),
                !cookie.path.contains(";"),
                !hasControlCharacters(cookie.domain),
                !cookie.domain.contains(";")
            else { return nil }

            let isDomainCookie = cookie.domain.hasPrefix(".")
            let bareHost = isDomainCookie ? String(cookie.domain.dropFirst()) : cookie.domain
            guard isPublicDomain(bareHost) else { return nil }
            let normalizedHost = (bareHost.hasSuffix(".") ? String(bareHost.dropLast()) : bareHost).lowercased()

            var properties: [HTTPCookiePropertyKey: Any] = [
                .name: cookie.name,
                .value: cookie.value,
                .path: cookie.path,
            ]
            if isDomainCookie {
                properties[.domain] = ".\(normalizedHost)"
            } else {
                guard let originURL = URL(string: "https://\(normalizedHost)") else { return nil }
                properties[.originURL] = originURL
            }
            if cookie.secure == true {
                properties[.secure] = "TRUE"
            }
            if cookie.httpOnly == true {
                properties[HTTPCookiePropertyKey(rawValue: "HttpOnly")] = "TRUE"
            }
            switch cookie.sameSite?.lowercased() {
            case "lax":
                properties[.sameSitePolicy] = HTTPCookieStringPolicy.sameSiteLax
            case "strict":
                properties[.sameSitePolicy] = HTTPCookieStringPolicy.sameSiteStrict
            default:
                break
            }
            if let expires = cookie.expires, expires > 0, expires.isFinite {
                properties[.expires] = Date(timeIntervalSince1970: expires)
            }
            return properties
        }

        /// Converts one handed-off cookie into an `HTTPCookie`, returning `nil` if invalid.
        public static func httpCookie(for cookie: Cookie) -> HTTPCookie? {
            cookieProperties(for: cookie).flatMap(HTTPCookie.init(properties:))
        }

        /// Converts all valid handed-off cookies into `HTTPCookie` values, dropping any that fail validation.
        public static func httpCookies(for cookies: [Cookie]) -> [HTTPCookie] {
            cookies.compactMap(httpCookie(for:))
        }

        private static func hasControlCharacters(_ text: String) -> Bool {
            text.unicodeScalars.contains { scalar in
                scalar.value <= 0x1F || scalar.value == 0x7F || (0x80...0x9F).contains(scalar.value)
            }
        }

        private static func isASCIILowercaseLetter(_ scalar: UnicodeScalar) -> Bool {
            scalar.value >= 0x61 && scalar.value <= 0x7A
        }

        private static func isDomainScalar(_ scalar: UnicodeScalar) -> Bool {
            isASCIILowercaseLetter(scalar)
                || (scalar.value >= 0x30 && scalar.value <= 0x39)
                || scalar.value == 0x2D
        }
    }
}
