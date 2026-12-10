import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI
import WebKit

// The sign-in's window, its view and its web view (`NetworkSignIn.swift` drives the steps).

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
            WKUserScript(
                source: WebNavigationPolicy.noPasskeys, injectionTime: .atDocumentStart, forMainFrameOnly: false))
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
                .font(Brand.sans(Brand.TextSize.line))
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
                if let words = flow.waitingInstructions(for: step), !words.isEmpty {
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
                    Text("Waiting for you in \(title)…").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                        Brand.muted)
                }
                if let fallback = step.fallbackFlow {
                    Chip(words: fallback == "phone" ? "Use phone number instead" : "Try another way", small: true) {
                        flow.start(flow: fallback)
                    }
                }
            }
        case .done:
            HStack(spacing: 8) {
                Text("✓").font(Brand.sans(Brand.TextSize.title, 650)).foregroundStyle(Brand.ok)
                Text("\(title) connected.").font(Brand.sans(Brand.TextSize.body, 600))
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
