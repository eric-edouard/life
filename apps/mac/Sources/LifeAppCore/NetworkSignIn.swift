import Foundation
import LifeAppWire
import Observation

// Mac-only local messaging network sign-in (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp` and never on iOS).
// Handles Telegram `app_keys`, `user_input` forms, `display_and_wait` (QR / PIN with optional phone fallback), and
// AppKit `WKWebView` cookie/header capture (`WKWebsiteDataStore.nonPersistent()`, torn down on close).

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
        guard let regex = try? Regex(pattern) else { return false }
        return url.contains(regex)
    }

    public static func field(_ name: String, inBody body: String) -> String? {
        if let object = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] {
            return object[name].map { "\($0)" }
        }
        return URLComponents(string: "?" + body)?.queryItems?.first { $0.name == name }?.value
    }
}

/// Drives one local messaging sign-in step by step against `LOCAL_PORT /network/sign-in`.
@MainActor @Observable
public final class NetworkSignIn {
    public enum Phase: Equatable, Sendable {
        case starting
        case step(SignInStep)
        case sending(SignInStep)
        case waiting(SignInStep)
        case done
        case failed(String)
    }

    public let network: String
    public private(set) var phase = Phase.starting
    private var activeFlow: String?
    private let call: @Sendable (SignInRequest) async throws -> SignInReply
    private var task: Task<Void, Never>?
    private var isStopped = false

    public static let needsNoSignIn = "doesn't need signing in now."

    public init(network: String, call: @escaping @Sendable (SignInRequest) async throws -> SignInReply) {
        self.network = network
        self.call = call
    }

    public func start(flow: String? = nil) {
        task?.cancel()
        isStopped = false
        activeFlow = flow
        phase = .starting
        task = Task { await run(.start(network, flow: flow)) }
    }

    public func submit(_ answers: [String: String]) {
        guard case .step(let step) = phase else { return }
        task?.cancel()
        phase = .sending(step)
        let flow = step.type == .appKeys ? activeFlow : nil
        task = Task { await run(.answering(step, of: network, flow: flow, with: answers)) }
    }

    public func stop() {
        isStopped = true
        task?.cancel()
        task = nil
    }

    /// Internal, not private, so the tests drive one exchange to its end with `await`.
    func run(_ first: SignInRequest) async {
        var request = first
        while !isStopped, !Task.isCancelled {
            let reply: SignInReply
            do {
                reply = try await call(request)
            } catch {
                if isStopped || Task.isCancelled { return }
                phase = Self.ending(error)
                return
            }
            if isStopped || Task.isCancelled { return }
            switch reply {
            case .done:
                phase = .done
                return
            case .step(let step) where step.type == .displayAndWait:
                phase = .waiting(step)
                request = .answering(step, of: network, with: nil)
            case .step(let step) where step.type == .unknown:
                phase = .failed("This sign-in step needs a newer Life app. Update Life, then try again.")
                return
            case .step(let step):
                phase = .step(step)
                return
            case .waiting:
                guard case .waiting(let step) = phase else {
                    phase = .failed("Life's sign-in response couldn't be read.")
                    return
                }
                request = .answering(step, of: network, with: nil)
            }
        }
    }

    /// What a waiting step tells him: how to scan a WhatsApp or Telegram code from the phone, else the step's own words.
    public func waitingInstructions(for step: SignInStep) -> String? {
        if step.display?.type == .qr {
            switch network {
            case "whatsapp":
                return "Open WhatsApp on your phone → Settings → Linked Devices → Link a Device, then scan this code."
            case "telegram":
                return "Open Telegram on your phone → Settings → Devices → Link Desktop Device, then scan this code."
            default:
                break
            }
        }
        return step.instructions
    }

    public static func ending(_ error: any Error) -> Phase {
        switch error {
        case NetworkSignInError.refused(let why):
            let words = why.hasPrefix("Not done: ") ? String(why.dropFirst("Not done: ".count)) : why
            return words.hasSuffix(needsNoSignIn) ? .done : .failed(words)
        case NetworkSignInError.unreachable:
            return .failed("Life isn't answering on this Mac right now.")
        default:
            return .failed(error.localizedDescription)
        }
    }
}

/// Checks that a web sign-in navigation stays on public `https:` (or `about:blank`), never local/file/custom schemes.
public enum WebNavigationPolicy {
    private static let blockedHosts: Set<String> = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]

    /// Passkeys can't work in an app's web view (no WebAuthn entitlement): a site offering one spins forever. Delete
    /// `PublicKeyCredential` so `'PublicKeyCredential' in window` is false, and reject `publicKey` calls on
    /// `navigator.credentials` with `NotSupportedError` so server-forced passkey screens fall back to password or code.
    public static let noPasskeys = """
        (() => {
          try {
            if (!delete window.PublicKeyCredential) {
              Object.defineProperty(window, 'PublicKeyCredential', { value: undefined, configurable: true });
            }
          } catch (e) {}
          try {
            const creds = navigator.credentials;
            const target = creds && (Object.getPrototypeOf(creds) || creds);
            if (target) {
              for (const m of ['get', 'create']) {
                const orig = target[m];
                if (typeof orig === 'function') {
                  Object.defineProperty(target, m, {
                    configurable: true,
                    writable: true,
                    value: function (opts) {
                      if (opts && opts.publicKey) {
                        return Promise.reject(
                          new DOMException('Passkeys are not supported in this window.', 'NotSupportedError'));
                      }
                      return orig.apply(this, arguments);
                    },
                  });
                }
              }
            }
          } catch (e) {}
        })();
        """

    public static func isAllowed(_ url: URL) -> Bool {
        if url.absoluteString == "about:blank" { return true }
        guard let scheme = url.scheme?.lowercased(), scheme == "https",
            let host = url.host?.lowercased(), !host.isEmpty
        else { return false }
        let trimmed = host.hasSuffix(".") ? String(host.dropLast()) : host
        if blockedHosts.contains(trimmed) || trimmed.hasSuffix(".localhost") { return false }
        if trimmed.hasPrefix("127.") { return false }
        return true
    }
}
