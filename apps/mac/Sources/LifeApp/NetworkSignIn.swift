import AppKit
import Observation
import SwiftUI
import WebKit

// Mac-only local messaging network sign-in (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp` and never on iOS).
// Handles Telegram `app_keys`, `user_input` forms, `display_and_wait` (QR / PIN with optional phone fallback), and
// AppKit `WKWebView` cookie/header capture (`WKWebsiteDataStore.nonPersistent()`, torn down on close).

enum NetworkSignInError: Error {
  case refused(String)
  case unreachable
}

struct SignInRequest: Encodable, Sendable, Equatable {
  var network: String
  var flow: String?
  var loginId: String?
  var stepId: String?
  var type: String?
  var answers: [String: String]?

  static func start(_ network: String, flow: String? = nil) -> Self {
    Self(network: network, flow: flow)
  }

  static func answering(
    _ step: SignInStep, of network: String, flow: String? = nil, with answers: [String: String]?
  ) -> Self {
    Self(
      network: network, flow: flow, loginId: step.loginId, stepId: step.stepId, type: step.type.rawValue,
      answers: answers)
  }
}

struct SignInStep: Decodable, Sendable, Equatable {
  enum Kind: String, Decodable, Sendable {
    case appKeys = "app_keys"
    case userInput = "user_input"
    case cookies
    case displayAndWait = "display_and_wait"
    case unknown

    init(from decoder: Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = Self(rawValue: raw) ?? .unknown
    }
  }

  struct Field: Decodable, Sendable, Equatable, Identifiable {
    let id: String
    let name: String
    let type: String?
    let description: String?
  }

  struct Cookies: Decodable, Sendable, Equatable {
    let url: URL
    let userAgent: String?
    let waitForUrlPattern: String?
    let extractJs: String?
    let fields: [CookieField]
  }

  struct CookieField: Decodable, Sendable, Equatable {
    let id: String
    let required: Bool
    let sources: [Source]
  }

  struct Source: Decodable, Sendable, Equatable {
    enum Kind: String, Decodable, Sendable {
      case cookie
      case localStorage = "local_storage"
      case requestHeader = "request_header"
      case requestBody = "request_body"
      case special
      case unknown

      init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
      }
    }

    let type: Kind
    let name: String
    let cookieDomain: String?
    let requestUrlRegex: String?
  }

  struct Display: Decodable, Sendable, Equatable {
    enum Kind: String, Decodable, Sendable {
      case qr
      case code
      case emoji
      case nothing
      case unknown

      init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
      }
    }

    let type: Kind
    let data: String?
  }

  let loginId: String
  let stepId: String
  let type: Kind
  let instructions: String?
  let opens: URL?
  let fallbackFlow: String?
  let fields: [Field]?
  let cookies: Cookies?
  let display: Display?
}

enum SignInReply: Equatable, Sendable {
  case step(SignInStep)
  case waiting
  case done

  private struct Wire: Decodable {
    let status: String
    let step: SignInStep?
  }

  static func parsed(_ data: Data) throws -> Self {
    let wire = try JSONDecoder().decode(Wire.self, from: data)
    switch (wire.status, wire.step) {
    case ("step", let step?): return .step(step)
    case ("waiting", _): return .waiting
    case ("done", _): return .done
    default: throw NetworkSignInError.refused("Life's sign-in response couldn't be read.")
    }
  }
}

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

/// AppKit `WKWebView` with a non-persistent data store for cookie-based bridge sign-in (Instagram, Messenger, LinkedIn).
/// Runs only inside macOS `Life.app` (notarized DMG); torn down completely when the window closes.
struct MacSignInWebView: NSViewRepresentable {
  let step: SignInStep.Cookies
  let caught: ([String: String]) -> Void

  func makeCoordinator() -> Catcher { Catcher(step: step, caught: caught) }

  func makeNSView(context: Context) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    let catcher = context.coordinator
    configuration.userContentController.addUserScript(
      WKUserScript(source: Catcher.noPasskeys, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    if step.fields.contains(where: { $0.sources.contains { [.requestHeader, .requestBody].contains($0.type) } }) {
      configuration.userContentController.addUserScript(
        WKUserScript(source: Catcher.requestHook, injectionTime: .atDocumentStart, forMainFrameOnly: false))
      configuration.userContentController.add(catcher, name: Catcher.handler)
    }
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.customUserAgent = step.userAgent
    view.navigationDelegate = catcher
    view.uiDelegate = catcher
    catcher.view = view
    catcher.watch = view.observe(\.url) { [weak catcher] _, _ in
      Task { @MainActor in await catcher?.check() }
    }
    if WebNavigationPolicy.isAllowed(step.url) {
      view.load(URLRequest(url: step.url))
    }
    return view
  }

  func updateNSView(_ nsView: WKWebView, context: Context) {}

  static func dismantleNSView(_ nsView: WKWebView, coordinator: Catcher) {
    nsView.stopLoading()
    nsView.navigationDelegate = nil
    nsView.uiDelegate = nil
    nsView.configuration.userContentController.removeAllScriptMessageHandlers()
    coordinator.watch = nil
  }

  @MainActor final class Catcher: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    static let handler = "signIn"
    /// Passkeys can't work in an app's web view (no WebAuthn entitlement): a site offering one spins forever, so hide
    /// WebAuthn and the site falls back to a password or a code.
    static let noPasskeys = """
      (() => { try {
        Object.defineProperty(window, 'PublicKeyCredential', { value: undefined, configurable: true });
        Object.defineProperty(navigator, 'credentials', { value: undefined, configurable: true });
      } catch (e) {} })();
      """
    static let requestHook = """
      (() => {
        const post = (url, headers, body) => { try { window.webkit.messageHandlers.signIn.postMessage(
          { url: String(url), headers, body: typeof body === 'string' ? body : null }); } catch (e) {} };
        const plain = (h) => { const o = {}; if (!h) return o;
          if (h instanceof Headers) h.forEach((v, k) => { o[k] = v; });
          else if (Array.isArray(h)) h.forEach(([k, v]) => { o[k] = v; }); else Object.assign(o, h); return o; };
        const fetched = window.fetch;
        window.fetch = function (input, init) {
          try { const req = input instanceof Request ? input : null;
            post(new URL(req ? req.url : input, location.href).href,
              plain((init && init.headers) || (req && req.headers)), init && init.body); } catch (e) {}
          return fetched.apply(this, arguments);
        };
        const X = XMLHttpRequest.prototype, open = X.open, set = X.setRequestHeader, send = X.send;
        X.open = function (m, u) { this.__u = new URL(u, location.href).href; this.__h = {}; return open.apply(this, arguments); };
        X.setRequestHeader = function (k, v) { if (this.__h) this.__h[k] = v; return set.apply(this, arguments); };
        X.send = function (b) { post(this.__u, this.__h || {}, b); return send.apply(this, arguments); };
      })();
      """

    let step: SignInStep.Cookies
    let caught: ([String: String]) -> Void
    weak var view: WKWebView?
    var watch: NSKeyValueObservation?
    private var found = SignInCatch()
    private var isChecking = false
    private var needsCheck = false
    private var isDone = false

    init(step: SignInStep.Cookies, caught: @escaping ([String: String]) -> Void) {
      (self.step, self.caught) = (step, caught)
    }

    func webView(
      _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
      decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
      guard let url = navigationAction.request.url, WebNavigationPolicy.isAllowed(url) else {
        decisionHandler(.cancel)
        return
      }
      decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      Task { await check() }
    }

    func webView(
      _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
      for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
      if let url = navigationAction.request.url, WebNavigationPolicy.isAllowed(url) {
        webView.load(navigationAction.request)
      }
      return nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      guard let body = message.body as? [String: Any], let url = body["url"] as? String,
        step.fields.contains(where: { $0.sources.contains { SignInCatch.matches(url, $0.requestUrlRegex) } })
      else { return }
      let headers = (body["headers"] as? [String: Any] ?? [:]).mapValues { "\($0)" }
      found.requests.append(.init(url: url, headers: headers, body: body["body"] as? String))
      Task { await check() }
    }

    func check() async {
      guard !isDone else { return }
      if isChecking {
        needsCheck = true
        return
      }
      isChecking = true
      defer { isChecking = false }
      repeat {
        needsCheck = false
        guard !isDone, let view, let url = view.url?.absoluteString,
          SignInCatch.matches(url, step.waitForUrlPattern)
        else { continue }
        found.cookies = await view.configuration.websiteDataStore.httpCookieStore.allCookies()
          .map { .init(name: $0.name, domain: $0.domain, value: $0.value) }
        let names = step.fields.flatMap(\.sources).filter { $0.type == .localStorage }.map(\.name)
        if !names.isEmpty,
          let stored = try? await view.callAsyncJavaScript(
            "const o = {}; for (const n of names) { const v = localStorage.getItem(n); if (v !== null) o[n] = v; } return o;",
            arguments: ["names": names], contentWorld: .page) as? [String: Any]
        {
          found.localStorage = stored.mapValues { "\($0)" }
        }
        if let js = step.extractJs,
          let extracted = try? await view.callAsyncJavaScript(
            "return await (\(js));", contentWorld: .page) as? [String: Any]
        {
          found.extracted = extracted.mapValues { "\($0)" }
        }
        guard !isDone, let answers = found.answers(for: step) else { continue }
        isDone = true
        found = SignInCatch()
        caught(answers)
        return
      } while needsCheck && !isDone
    }
  }
}

/// Shared SwiftUI view for signing in a messaging bridge on macOS (opened from SetupWindow or MenuBar).
struct NetworkSignInView: View {
  let title: String
  let flow: NetworkSignIn
  let onWebMode: (Bool) -> Void
  let onClose: () -> Void
  @State private var values: [String: String] = [:]

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 10) {
        Integration.icon(flow.network, size: 28)
        Text("Connect \(title)").font(Brand.sans(20, 650))
        Spacer()
      }
      .padding(.top, 26)
      content
      Spacer(minLength: 0)
      footer
    }
    .padding(.horizontal, 28)
    .padding(.bottom, 24)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Brand.bg)
    .foregroundStyle(Brand.fg)
    .environment(\.colorScheme, .dark)
    .onChange(of: isWebStep, initial: true) { _, web in onWebMode(web) }
    .onChange(of: flow.phase) { _, now in
      if case .step(let s) = now, s.type != .cookies { values = [:] }
      if now == .done {
        Task {
          try? await Task.sleep(for: .seconds(1))
          onClose()
        }
      }
    }
  }

  private var isWebStep: Bool {
    if case .step(let s) = flow.phase, s.cookies != nil { return true }
    return false
  }

  private func waitingInstructions(for step: SignInStep) -> String? {
    if step.display?.type == .qr {
      switch flow.network {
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

  @ViewBuilder private var content: some View {
    switch flow.phase {
    case .starting:
      HStack(spacing: 10) {
        Spinner()
        Text("Setting up \(title)…").font(Brand.sans(14.5)).foregroundStyle(Brand.muted)
      }
      .padding(.top, 12)
    case .step(let step) where step.cookies != nil:
      if let cookies = step.cookies {
        Text(
          "Sign in below. Password autofill and passkeys don't work in this window: use your password, or a code sent to your phone. Life reads the session in memory only and closes this window automatically once \(title) connects."
        )
        .font(Brand.sans(13.5))
        .foregroundStyle(Brand.muted)
        MacSignInWebView(step: cookies) { answers in
          flow.submit(answers)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipShape(RoundedRectangle(cornerRadius: Brand.control))
      }
    case .step(let step), .sending(let step):
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if let words = step.instructions, !words.isEmpty {
            Text(words).font(Brand.sans(14)).foregroundStyle(Brand.muted).lineSpacing(3)
          }
          if let opens = step.opens {
            Chip(words: "Open \(opens.host ?? opens.absoluteString)") { Browser.open(opens) }
          }
          ForEach(step.fields ?? []) { field in
            Field(
              label: field.name,
              text: Binding(get: { values[field.id] ?? "" }, set: { values[field.id] = $0 }),
              secure: field.type == "password" || field.type == "token"
            )
            .disabled(flow.phase != .step(step))
            if let desc = field.description, !desc.isEmpty {
              Text(desc).font(Brand.sans(12.5)).foregroundStyle(Brand.muted)
            }
          }
        }
      }
      .scrollIndicators(.hidden)
    case .waiting(let step):
      VStack(alignment: .leading, spacing: 14) {
        if let words = waitingInstructions(for: step), !words.isEmpty {
          Text(words).font(Brand.sans(14)).foregroundStyle(Brand.muted).lineSpacing(3)
        }
        if let display = step.display, let data = display.data {
          if display.type == .qr, let image = QR.image(data) {
            HStack {
              Spacer()
              QRCode(image: image)
              Spacer()
            }
          } else {
            KeyBlock(key: data)
            if display.type == .code {
              HStack {
                Spacer()
                Chip(words: "Copy code") {
                  NSPasteboard.general.clearContents()
                  NSPasteboard.general.setString(data, forType: .string)
                }
                Spacer()
              }
            }
          }
        }
        HStack(spacing: 8) {
          Spinner()
          Text("Waiting for you in \(title)…").font(Brand.sans(13.5)).foregroundStyle(Brand.muted)
        }
        if let fallback = step.fallbackFlow {
          Chip(words: fallback == "phone" ? "Use phone number instead" : "Try another way", small: true) {
            flow.start(flow: fallback)
          }
        }
      }
    case .done:
      HStack(spacing: 8) {
        Text("✓").font(Brand.sans(16, 650)).foregroundStyle(Brand.ok)
        Text("\(title) connected.").font(Brand.sans(15, 600))
      }
      .padding(.top, 12)
    case .failed(let why):
      Text(why).font(Brand.sans(14)).foregroundStyle(Brand.flag).lineSpacing(3)
    }
  }

  @ViewBuilder private var footer: some View {
    HStack(spacing: 10) {
      Spacer()
      switch flow.phase {
      case .step(let step) where step.cookies == nil:
        let isFilled = (step.fields ?? []).allSatisfy { !(values[$0.id] ?? "").trimmed.isEmpty }
        Button("Continue") {
          let answers = values
          values = [:]
          flow.submit(answers)
        }
        .buttonStyle(CreamButton())
        .disabled(!isFilled)
        .opacity(isFilled ? 1 : 0.45)
      case .sending:
        HStack(spacing: 8) {
          Spinner()
          Text("Signing in…").font(Brand.sans(14)).foregroundStyle(Brand.muted)
        }
      case .failed:
        Button("Try again") { flow.start() }.buttonStyle(CreamButton())
      default:
        EmptyView()
      }
    }
  }
}

/// Manages one macOS window for messaging bridge sign-in, shared by `SetupWindow` and `MenuBar`.
enum NetworkSignInWindow {
  @MainActor private static var window: NSWindow?
  @MainActor private static var flow: NetworkSignIn?
  @MainActor private static var closeObserver: NSObjectProtocol?

  @MainActor
  static func show(network: String, title: String, supervisor: Supervisor, onDone: (@MainActor () -> Void)? = nil) {
    close()
    let signIn = NetworkSignIn(network: network) { request in
      guard let status = await MainActor.run(body: { supervisor.info?.status }) else {
        throw NetworkSignInError.unreachable
      }
      return try await status.signInToNetwork(request)
    }
    let win = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 480, height: 540),
      styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
    win.appearance = NSAppearance(named: .darkAqua)
    win.title = "Connect \(title)"
    win.titlebarAppearsTransparent = true
    win.titleVisibility = .hidden
    win.backgroundColor = .black
    win.isReleasedWhenClosed = false
    win.contentView = NSHostingView(
      rootView: NetworkSignInView(
        title: title,
        flow: signIn,
        onWebMode: { [weak win] web in
          guard let win else { return }
          let size = web ? NSSize(width: 540, height: 680) : NSSize(width: 480, height: 540)
          if win.contentLayoutRect.size != size { win.setContentSize(size) }
        },
        onClose: { [weak win] in win?.close() }
      )
    )
    win.center()
    self.window = win
    self.flow = signIn
    self.closeObserver = NotificationCenter.default.addObserver(
      forName: NSWindow.willCloseNotification, object: win, queue: .main
    ) { [weak win] _ in
      MainActor.assumeIsolated {
        let succeeded = signIn.phase == .done
        signIn.stop()
        // Synchronously dismantle NSHostingView/MacSignInWebView so WKWebView and its non-persistent data store tear down on close.
        win?.contentView = nil
        self.flow = nil
        self.window = nil
        if let obs = self.closeObserver {
          NotificationCenter.default.removeObserver(obs)
          self.closeObserver = nil
        }
        Task {
          await supervisor.refreshIntegrations()
          if succeeded {
            await supervisor.restart()
            onDone?()
          }
        }
      }
    }
    NSApp.activate()
    win.makeKeyAndOrderFront(nil)
    signIn.start()
  }

  @MainActor
  static func close() {
    flow?.stop()
    window?.contentView = nil
    window?.close()
    flow = nil
    window = nil
    if let obs = closeObserver {
      NotificationCenter.default.removeObserver(obs)
      closeObserver = nil
    }
  }
}
