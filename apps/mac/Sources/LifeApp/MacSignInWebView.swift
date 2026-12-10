import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI
import WebKit
import os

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

        private func script(_ source: String, arguments: [String: Any] = [:]) async -> [String: Any]? {
            guard let view else { return nil }
            do {
                return try await view.callAsyncJavaScript(source, arguments: arguments, contentWorld: .page)
                    as? [String: Any]
            } catch {
                Logger(subsystem: "app.life.mac", category: "sign-in").debug("Sign-in page data is not ready")
                return nil
            }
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
                    let stored = await script(
                        "const o = {}; for (const n of names) { const v = localStorage.getItem(n); if (v !== null) o[n] = v; } return o;",
                        arguments: ["names": names])
                {
                    found.localStorage = stored.mapValues { "\($0)" }
                }
                if let js = step.extractJs,
                    let extracted = await script(
                        "return await (\(js));")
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
