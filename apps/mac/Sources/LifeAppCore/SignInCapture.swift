import Foundation
import LifeAppWire

/// Captures cookies, local storage, fetch/XHR headers/body, and `extractJs` values in memory only.
public struct SignInCatch: Sendable, Equatable {
    public struct Cookie: Sendable, Equatable {
        public let name, domain, value: String

        public init(name: String, domain: String, value: String) {
            (self.name, self.domain, self.value) = (name, domain, value)
        }
    }

    public struct Request: Sendable, Equatable {
        public let url: String
        public let headers: [String: String]
        public let body: String?

        public init(url: String, headers: [String: String], body: String?) {
            (self.url, self.headers, self.body) = (url, headers, body)
        }
    }

    public var cookies: [Cookie] = []
    public var localStorage: [String: String] = [:]
    public var requests: [Request] = []
    public var extracted: [String: String] = [:]

    public init() {}

    public func answers(for step: SignInStep.Cookies) -> [String: String]? {
        var answers: [String: String] = [:]
        for field in step.fields {
            if let value = extracted[field.id] ?? field.sources.lazy.compactMap(value(of:)).first {
                answers[field.id] = value
            } else if field.required {
                return nil
            }
        }
        return answers
    }

    private func value(of source: SignInStep.Source) -> String? {
        switch source.type {
        case .cookie:
            cookies.last { $0.name == source.name && Self.isDomain($0.domain, in: source.cookieDomain) }?.value
        case .localStorage:
            localStorage[source.name]
        case .requestHeader:
            requests.reversed().lazy
                .filter { Self.matches($0.url, source.requestUrlRegex) }
                .compactMap { $0.headers.first { $0.key.caseInsensitiveCompare(source.name) == .orderedSame }?.value }
                .first
        case .requestBody:
            requests.reversed().lazy
                .filter { Self.matches($0.url, source.requestUrlRegex) }
                .compactMap { $0.body.flatMap { Self.field(source.name, inBody: $0) } }
                .first
        case .special, .unknown:
            nil
        }
    }

    public static func isDomain(_ domain: String, in wanted: String?) -> Bool {
        guard let wanted else { return true }
        let (have, want) = (domain.trimmingPrefix("."), wanted.trimmingPrefix("."))
        return have == want || want.hasSuffix("." + have) || have.hasSuffix("." + want)
    }

    public static func matches(_ url: String, _ pattern: String?) -> Bool {
        guard let pattern else { return true }
        do { return url.contains(try Regex(pattern)) } catch { return false }
    }

    public static func field(_ name: String, inBody body: String) -> String? {
        do {
            if let object = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] {
                return object[name].map { "\($0)" }
            }
        } catch { /* A non-JSON form body is parsed as query fields below. */  }
        return URLComponents(string: "?" + body)?.queryItems?.first { $0.name == name }?.value
    }
}
