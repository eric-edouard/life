import LifeMessaging
import LifeWire
import SwiftUI
import WebKit
import os

/// Isolated, non-persistent `WKWebView` for reconnecting browser-cookie messaging bridges (Instagram, Messenger,
/// LinkedIn) directly from the iPhone app. Reads the session in memory only and clears it immediately after capture.
internal struct PhoneSignInWebView: UIViewRepresentable {
    @MainActor internal final class Catcher: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        internal static let handler: String = "signIn"

        internal let step: NetworkReconnectStep.Cookies
        internal let caught: ([String: String]) -> Void
        internal weak var view: WKWebView?
        internal var watch: NSKeyValueObservation?
        private var found: PhoneSignInCatch = .init()
        private var isChecking: Bool = false
        private var needsCheck: Bool = false
        private var isDone: Bool = false

        internal init(step: NetworkReconnectStep.Cookies, caught: @escaping ([String: String]) -> Void) {
            self.step = step
            self.caught = caught
        }

        internal func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            await Task.yield()
            guard let url: URL = navigationAction.request.url, PhoneWebNavigationPolicy.isAllowed(url) else {
                return .cancel
            }
            return .allow
        }

        internal func webView(_: WKWebView, didFinish _: WKNavigation?) {
            Task { await check() }
        }

        internal func webView(
            _ webView: WKWebView,
            createWebViewWith _: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            if let url: URL = navigationAction.request.url, PhoneWebNavigationPolicy.isAllowed(url) {
                webView.load(navigationAction.request)
            }
            return nil
        }

        internal func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            guard !isDone,
                let body: [String: Any] = message.body as? [String: Any],
                let url: String = body["url"] as? String,
                PhoneSignInCatch.shouldCaptureRequest(url, for: step)
            else { return }
            let headers: [String: String] = (body["headers"] as? [String: Any] ?? [:]).mapValues { "\($0)" }
            found.requests.append(.init(url: url, headers: headers, body: body["body"] as? String))
            Task { await check() }
        }

        /// Stops capture immediately and wipes any in-memory session values on view teardown.
        internal func stop() {
            isDone = true
            found = .init()
            view = nil
            watch = nil
        }

        /// The step's local storage names and `extractJs` values, read from the page; nothing once stopped.
        private func readPageValues() async {
            let names: [String] = step.fields.flatMap(\.sources).filter { $0.type == .localStorage }.map(\.name)
            if !names.isEmpty {
                let stored: [String: Any] = await script(
                    "const o = {}; for (const n of names) { const v = localStorage.getItem(n); if (v !== null) o[n] = v; } return o;",
                    arguments: ["names": names])
                if !isDone, !stored.isEmpty { found.localStorage = stored.mapValues { "\($0)" } }
            }
            if let extractJs: String = step.extractJs {
                let extracted: [String: Any] = await script("return await (\(extractJs));")
                if !isDone, !extracted.isEmpty { found.extracted = extracted.mapValues { "\($0)" } }
            }
        }

        internal func check() async {
            guard !isDone else { return }
            if isChecking {
                needsCheck = true
                return
            }
            isChecking = true
            defer { isChecking = false }
            repeat {
                needsCheck = false
                guard !isDone, let view, let url: String = view.url?.absoluteString,
                    PhoneSignInCatch.matches(url, step.waitForUrlPattern)
                else { continue }
                let cookies: [PhoneSignInCatch.Cookie] = await view.configuration.websiteDataStore.httpCookieStore
                    .allCookies().map { .init(name: $0.name, domain: $0.domain, value: $0.value) }
                guard !isDone else { return }
                found.cookies = cookies
                await readPageValues()
                guard !isDone, case .ready(let answers) = found.answers(for: step) else { continue }
                isDone = true
                found = .init()
                caught(answers)
                return
            } while needsCheck && !isDone
        }

        private func script(_ source: String, arguments: [String: Any] = [:]) async -> [String: Any] {
            guard let view else { return [:] }
            do {
                return try await view.callAsyncJavaScript(source, arguments: arguments, contentWorld: .page)
                    as? [String: Any] ?? [:]
            } catch {
                Logger(subsystem: "com.ericedouard.life", category: "sign-in").debug("Sign-in page data is not ready")
                return [:]
            }
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    internal let step: NetworkReconnectStep.Cookies
    internal let caught: ([String: String]) -> Void

    internal static func dismantleUIView(_ uiView: WKWebView, coordinator: Catcher) {
        coordinator.stop()
        uiView.stopLoading()
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
        uiView.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    internal func makeCoordinator() -> Catcher { Catcher(step: step, caught: caught) }

    internal func makeUIView(context: Context) -> WKWebView {
        let configuration: WKWebViewConfiguration = .init()
        configuration.websiteDataStore = .nonPersistent()
        if PhoneWebNavigationPolicy.prefersDesktopContent(for: step.userAgent) {
            configuration.defaultWebpagePreferences.preferredContentMode = .desktop
        }
        let catcher: Catcher = context.coordinator
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: PhoneWebNavigationPolicy.noPasskeys,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false
            ))
        if step.fields.contains(where: { $0.sources.contains { [.requestHeader, .requestBody].contains($0.type) } }) {
            configuration.userContentController.addUserScript(
                WKUserScript(
                    source: PhoneWebNavigationPolicy.requestHook,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: false
                ))
            configuration.userContentController.add(catcher, name: Catcher.handler)
        }
        let view: WKWebView = .init(frame: .zero, configuration: configuration)
        view.customUserAgent = step.userAgent
        view.navigationDelegate = catcher
        view.uiDelegate = catcher
        catcher.view = view
        catcher.watch = view.observe(\.url) { [weak catcher] _, _ in
            Task { @MainActor in await catcher?.check() }
        }
        if PhoneWebNavigationPolicy.isAllowed(step.url) {
            view.load(URLRequest(url: step.url))
        }
        return view
    }

    internal func updateUIView(_: WKWebView, context _: Context) {
        // Step changes recreate the web view via `.id(step.stepId)`.
    }
}
