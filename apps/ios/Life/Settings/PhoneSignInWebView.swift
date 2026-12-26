import LifeWire
import SwiftUI
import WebKit
import os

/// Isolated, non-persistent `WKWebView` for reconnecting browser-cookie messaging bridges (Instagram, Messenger,
/// LinkedIn) directly from the iPhone app. Reads the session in memory only and clears it immediately after capture.
internal struct PhoneSignInWebView: UIViewRepresentable {
    @MainActor internal final class Catcher: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        internal static let handler: String = "signIn"

        internal let step: BridgeSignInStep.Cookies
        internal let caught: ([String: String]) -> Void
        internal weak var view: WKWebView?
        internal var watch: NSKeyValueObservation?
        private var found: BridgeSignInCatch = .init()
        private var isChecking: Bool = false
        private var needsCheck: Bool = false
        private var isDone: Bool = false

        internal init(step: BridgeSignInStep.Cookies, caught: @escaping ([String: String]) -> Void) {
            self.step = step
            self.caught = caught
        }

        internal func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            await Task.yield()
            guard let url: URL = navigationAction.request.url, BridgeSignInPage.isAllowed(url) else {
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
            if let url: URL = navigationAction.request.url, BridgeSignInPage.isAllowed(url) {
                webView.load(navigationAction.request)
            }
            return nil
        }

        internal func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            guard !isDone,
                BridgeSignInPage.acceptsCaughtMessage(
                    isMainFrame: message.frameInfo.isMainFrame,
                    frameURL: message.frameInfo.request.url,
                    pageURL: view?.url
                ),
                let body: [String: Any] = message.body as? [String: Any],
                let url: String = body["url"] as? String,
                BridgeSignInCatch.shouldCaptureRequest(url, for: step)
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
                    BridgeSignInPage.readLocalStorage, arguments: ["names": names])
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
                    BridgeSignInCatch.matches(url, step.waitForUrlPattern)
                else { continue }
                let cookies: [BridgeSignInCatch.Cookie] = await view.configuration.websiteDataStore.httpCookieStore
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

    internal let step: BridgeSignInStep.Cookies
    internal let caught: ([String: String]) -> Void

    /// Keeps the active form field visible above the iOS keyboard inside `WKWebView` (including desktop login pages
    /// without a mobile viewport or with locked `100vh`/`overflow: hidden` containers like Messenger, and tall headers
    /// like LinkedIn).
    private static let keepFocusedInputVisible: String = """
        (() => {
          if (document.head && !document.querySelector('meta[name="viewport"]')) {
            const m = document.createElement('meta');
            m.name = 'viewport';
            m.content = 'width=device-width, initial-scale=1, maximum-scale=1';
            document.head.appendChild(m);
          }
          let padApplied = false;
          let shiftY = 0;
          const isField = (el) => {
            if (!el || !el.tagName) return false;
            const tag = el.tagName.toUpperCase();
            return tag === 'INPUT' || tag === 'TEXTAREA';
          };
          const scrollToField = (el) => {
            if (!isField(el) || !document.body) return;
            try {
              const desiredTop = 64;
              const delta = el.getBoundingClientRect().top - desiredTop;
              if (Math.abs(delta) < 12) return;
              const beforeY = window.scrollY;
              window.scrollTo(0, Math.max(0, beforeY + delta));
              const remaining = el.getBoundingClientRect().top - desiredTop;
              if (window.scrollY === beforeY && remaining > 16) {
                shiftY = Math.max(0, shiftY + remaining);
                document.body.style.setProperty('margin-top', `-${shiftY}px`, 'important');
              }
            } catch (e) {}
          };
          const reveal = (el) => {
            if (!isField(el)) return;
            if (!padApplied && document.body) {
              document.documentElement.style.setProperty('overflow-y', 'auto', 'important');
              document.body.style.setProperty('overflow-y', 'auto', 'important');
              document.body.style.setProperty('padding-bottom', '480px', 'important');
              padApplied = true;
            }
            for (const ms of [120, 350, 650]) {
              setTimeout(() => scrollToField(document.activeElement), ms);
            }
          };
          document.addEventListener('focusin', (e) => reveal(e.target), true);
          document.addEventListener('focusout', () => {
            setTimeout(() => {
              if (!isField(document.activeElement) && document.body) {
                if (padApplied) {
                  document.documentElement.style.removeProperty('overflow-y');
                  document.body.style.removeProperty('overflow-y');
                  document.body.style.removeProperty('padding-bottom');
                  padApplied = false;
                }
                if (shiftY !== 0) {
                  document.body.style.removeProperty('margin-top');
                  shiftY = 0;
                }
              }
            }, 300);
          }, true);
          if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', () => scrollToField(document.activeElement));
          }
        })();
        """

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
        // Keep mobile content mode so desktop-UA login pages (like Messenger) stay at 1x width instead of zooming 2.5x
        // behind the iOS keyboard; `view.customUserAgent` below still sends the desktop UA header the site expects.
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        let catcher: Catcher = context.coordinator
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: BridgeSignInPage.noPasskeys,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false
            ))
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: Self.keepFocusedInputVisible,
                injectionTime: .atDocumentEnd,
                forMainFrameOnly: true
            ))
        if step.fields.contains(where: { $0.sources.contains { [.requestHeader, .requestBody].contains($0.type) } }) {
            configuration.userContentController.addUserScript(
                WKUserScript(
                    source: BridgeSignInPage.requestHook,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true
                ))
            configuration.userContentController.add(catcher, name: Catcher.handler)
        }
        let view: WKWebView = .init(frame: .zero, configuration: configuration)
        view.customUserAgent = step.userAgent
        view.scrollView.keyboardDismissMode = .interactive
        view.navigationDelegate = catcher
        view.uiDelegate = catcher
        catcher.view = view
        catcher.watch = view.observe(\.url) { [weak catcher] _, _ in
            Task { @MainActor in await catcher?.check() }
        }
        if BridgeSignInPage.isAllowed(step.url) {
            view.load(URLRequest(url: step.url))
        }
        return view
    }

    internal func updateUIView(_: WKWebView, context _: Context) {
        // Step changes recreate the web view via `.id(step.stepId)`.
    }
}
