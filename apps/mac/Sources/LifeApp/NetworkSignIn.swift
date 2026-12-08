import Foundation
import LifeAppWire
import Observation

// Mac-only local messaging network sign-in (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp` and never on iOS).
// Handles Telegram `app_keys`, `user_input` forms, `display_and_wait` (QR / PIN with optional phone fallback), and
// AppKit `WKWebView` cookie/header capture (`WKWebsiteDataStore.nonPersistent()`, torn down on close).

/// Captures cookies, local storage, fetch/XHR headers/body, and `extractJs` values in memory only.
struct SignInCatch: Sendable, Equatable {
  struct Cookie: Sendable, Equatable {
    let name, domain, value: String
  }

  struct Request: Sendable, Equatable {
    let url: String
    let headers: [String: String]
    let body: String?
  }

  var cookies: [Cookie] = []
  var localStorage: [String: String] = [:]
  var requests: [Request] = []
  var extracted: [String: String] = [:]

  func answers(for step: SignInStep.Cookies) -> [String: String]? {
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

  static func isDomain(_ domain: String, in wanted: String?) -> Bool {
    guard let wanted else { return true }
    let (have, want) = (domain.trimmingPrefix("."), wanted.trimmingPrefix("."))
    return have == want || want.hasSuffix("." + have) || have.hasSuffix("." + want)
  }

  static func matches(_ url: String, _ pattern: String?) -> Bool {
    guard let pattern else { return true }
    guard let regex = try? Regex(pattern) else { return false }
    return url.contains(regex)
  }

  static func field(_ name: String, inBody body: String) -> String? {
    if let object = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] {
      return object[name].map { "\($0)" }
    }
    return URLComponents(string: "?" + body)?.queryItems?.first { $0.name == name }?.value
  }
}

/// Drives one local messaging sign-in step by step against `LOCAL_PORT /network/sign-in`.
@MainActor @Observable
final class NetworkSignIn {
  enum Phase: Equatable {
    case starting
    case step(SignInStep)
    case sending(SignInStep)
    case waiting(SignInStep)
    case done
    case failed(String)
  }

  let network: String
  private(set) var phase = Phase.starting
  private var activeFlow: String?
  private let call: @Sendable (SignInRequest) async throws -> SignInReply
  private var task: Task<Void, Never>?
  private var isStopped = false

  static let needsNoSignIn = "doesn't need signing in now."

  init(network: String, call: @escaping @Sendable (SignInRequest) async throws -> SignInReply) {
    self.network = network
    self.call = call
  }

  func start(flow: String? = nil) {
    task?.cancel()
    isStopped = false
    activeFlow = flow
    phase = .starting
    task = Task { await run(.start(network, flow: flow)) }
  }

  func submit(_ answers: [String: String]) {
    guard case .step(let step) = phase else { return }
    task?.cancel()
    phase = .sending(step)
    let flow = step.type == .appKeys ? activeFlow : nil
    task = Task { await run(.answering(step, of: network, flow: flow, with: answers)) }
  }

  func stop() {
    isStopped = true
    task?.cancel()
    task = nil
  }

  private func run(_ first: SignInRequest) async {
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

  static func ending(_ error: any Error) -> Phase {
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
enum WebNavigationPolicy {
  private static let blockedHosts: Set<String> = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]

  static func isAllowed(_ url: URL) -> Bool {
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
