import Foundation
import LifeWire

/// Captures cookies, local storage, fetch/XHR headers/body, and `extractJs` values in memory only during a phone
/// `cookies` reconnect step (Instagram, Messenger, LinkedIn).
public struct PhoneSignInCatch: Sendable, Equatable {
    /// Outcome of evaluating captured values against a `cookies` step.
    public enum Answers: Sendable, Equatable {
        /// At least one required field is still missing.
        case waiting
        /// Every required field is captured and ready to submit.
        case ready([String: String])
    }

    /// One HTTP cookie read from the isolated sign-in web view.
    public struct Cookie: Sendable, Equatable {
        /// Cookie name.
        public let name: String
        /// Cookie domain.
        public let domain: String
        /// Cookie value.
        public let value: String

        /// Creates a captured cookie value.
        public init(name: String, domain: String, value: String) {
            self.name = name
            self.domain = domain
            self.value = value
        }
    }

    /// One intercepted fetch/XHR request from the sign-in web view.
    public struct Request: Sendable, Equatable {
        /// Request URL string.
        public let url: String
        /// Captured request headers.
        public let headers: [String: String]
        /// Optional request body string.
        public let body: String?

        /// Creates a captured request value.
        public init(url: String, headers: [String: String], body: String?) {
            self.url = url
            self.headers = headers
            self.body = body
        }
    }

    /// Cookies read from the non-persistent web view store.
    public var cookies: [Cookie] = []
    /// Values read from `window.localStorage`.
    public var localStorage: [String: String] = [:]
    /// Intercepted fetch/XHR requests matching a field's `requestUrlRegex`.
    public var requests: [Request] = []
    /// Values returned by `step.extractJs`.
    public var extracted: [String: String] = [:]

    /// Creates an empty capture buffer.
    public init() {
        // Empty initial state.
    }

    /// Returns whether cookie `domain` matches an optional expected `wanted` domain suffix.
    public static func isDomain(_ domain: String, in wanted: String?) -> Bool {
        guard let wanted else { return true }
        let have: Substring = domain.trimmingPrefix(".")
        let want: Substring = wanted.trimmingPrefix(".")
        return have == want || want.hasSuffix("." + have) || have.hasSuffix("." + want)
    }

    /// Returns whether `url` matches an optional regex `pattern` (`nil` matches everything; invalid regex matches nothing).
    public static func matches(_ url: String, _ pattern: String?) -> Bool {
        guard let pattern else { return true }
        do {
            return url.contains(try Regex(pattern))
        } catch {
            return false
        }
    }

    /// Extracts a non-empty named field from a JSON or URL-encoded form request body.
    public static func field(_ name: String, inBody body: String) -> String? {
        do {
            if let object: [String: Any] = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] {
                return object[name].flatMap { $0 is NSNull ? nil : Self.nonEmpty("\($0)") }
            }
        } catch {
            // Non-JSON form bodies fall through to query-item parsing below.
        }
        return URLComponents(string: "?" + body)?.queryItems?
            .first { $0.name == name && Self.nonEmpty($0.value) != nil }?.value
    }

    /// Returns whether a fetch/XHR request to `url` should be buffered for `step` (only `.requestHeader` / `.requestBody` sources).
    public static func shouldCaptureRequest(_ url: String, for step: NetworkReconnectStep.Cookies) -> Bool {
        step.fields.contains { field in
            field.sources.contains { source in
                [.requestHeader, .requestBody].contains(source.type) && Self.matches(url, source.requestUrlRegex)
            }
        }
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        return value
    }

    /// Resolves all fields for `step`; returns `.waiting` while any required field is still missing.
    public func answers(for step: NetworkReconnectStep.Cookies) -> Answers {
        var answers: [String: String] = [:]
        for field: NetworkReconnectStep.CookieField in step.fields {
            if let value: String = Self.nonEmpty(extracted[field.id])
                ?? field.sources.lazy.compactMap(value(of:)).first
            {
                answers[field.id] = value
            } else if field.required {
                return .waiting
            }
        }
        return .ready(answers)
    }

    private func value(of source: NetworkReconnectStep.CookieSource) -> String? {
        switch source.type {
        case .cookie:
            cookies.last { cookie in
                cookie.name == source.name && Self.isDomain(cookie.domain, in: source.cookieDomain)
                    && !cookie.value.isEmpty
            }?.value
        case .localStorage:
            Self.nonEmpty(localStorage[source.name])
        case .requestHeader:
            requests.reversed().lazy
                .filter { Self.matches($0.url, source.requestUrlRegex) }
                .compactMap { request in
                    Self.nonEmpty(
                        request.headers.first { $0.key.caseInsensitiveCompare(source.name) == .orderedSame }?.value)
                }
                .first
        case .requestBody:
            requests.reversed().lazy
                .filter { Self.matches($0.url, source.requestUrlRegex) }
                .compactMap { $0.body.flatMap { Self.field(source.name, inBody: $0) } }
                .first
        case .special:
            Self.nonEmpty(extracted[source.name])
        case .unknown:
            nil
        }
    }
}
