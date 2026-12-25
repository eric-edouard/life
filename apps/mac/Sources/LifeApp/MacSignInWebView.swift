import AppKit
import LifeWire
import SwiftUI
import WebKit
import os

struct MacSignInWebView: NSViewRepresentable {
    let step: BridgeSignInStep.Cookies
    let caught: ([String: String]) -> Void

    func makeCoordinator() -> Catcher { Catcher(step: step, caught: caught) }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let catcher = context.coordinator
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: BridgeSignInPage.noPasskeys, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        if step.fields.contains(where: { $0.sources.contains { [.requestHeader, .requestBody].contains($0.type) } }) {
            configuration.userContentController.addUserScript(
                WKUserScript(
                    source: BridgeSignInPage.requestHook, injectionTime: .atDocumentStart, forMainFrameOnly: true))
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
        if BridgeSignInPage.isAllowed(step.url) {
            view.load(URLRequest(url: step.url))
        }
        return view
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}

    static func dismantleNSView(_ nsView: WKWebView, coordinator: Catcher) {
        coordinator.stop()
        nsView.stopLoading()
        nsView.navigationDelegate = nil
        nsView.uiDelegate = nil
        nsView.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    @MainActor final class Catcher: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        static let handler = "signIn"

        let step: BridgeSignInStep.Cookies
        let caught: ([String: String]) -> Void
        weak var view: WKWebView?
        var watch: NSKeyValueObservation?
        private var found = BridgeSignInCatch()
        private var isChecking = false
        private var needsCheck = false
        private var isDone = false

        init(step: BridgeSignInStep.Cookies, caught: @escaping ([String: String]) -> Void) {
            (self.step, self.caught) = (step, caught)
        }

        func webView(
            _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url, BridgeSignInPage.isAllowed(url) else {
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
            if let url = navigationAction.request.url, BridgeSignInPage.isAllowed(url) {
                webView.load(navigationAction.request)
            }
            return nil
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard !isDone,
                BridgeSignInPage.acceptsCaughtMessage(
                    isMainFrame: message.frameInfo.isMainFrame,
                    frameURL: message.frameInfo.request.url,
                    pageURL: view?.url
                ),
                let body = message.body as? [String: Any], let url = body["url"] as? String,
                BridgeSignInCatch.shouldCaptureRequest(url, for: step)
            else { return }
            let headers = (body["headers"] as? [String: Any] ?? [:]).mapValues { "\($0)" }
            found.requests.append(.init(url: url, headers: headers, body: body["body"] as? String))
            Task { await check() }
        }

        /// Stops capture immediately and wipes any in-memory session values on view teardown.
        func stop() {
            isDone = true
            found = BridgeSignInCatch()
            view = nil
            watch = nil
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
                    BridgeSignInCatch.matches(url, step.waitForUrlPattern)
                else { continue }
                let cookies = await view.configuration.websiteDataStore.httpCookieStore.allCookies()
                    .map { BridgeSignInCatch.Cookie(name: $0.name, domain: $0.domain, value: $0.value) }
                guard !isDone else { return }
                found.cookies = cookies
                let names = step.fields.flatMap(\.sources).filter { $0.type == .localStorage }.map(\.name)
                if !names.isEmpty,
                    let stored = await script(
                        BridgeSignInPage.readLocalStorage, arguments: ["names": names])
                {
                    if !isDone { found.localStorage = stored.mapValues { "\($0)" } }
                }
                if let js = step.extractJs,
                    let extracted = await script(
                        "return await (\(js));")
                {
                    if !isDone { found.extracted = extracted.mapValues { "\($0)" } }
                }
                guard !isDone, case .ready(let answers) = found.answers(for: step) else { continue }
                isDone = true
                found = BridgeSignInCatch()
                caught(answers)
                return
            } while needsCheck && !isDone
        }
    }
}

/// Shared SwiftUI view for signing in a messaging bridge on macOS (opened from SetupWindow or MenuBar).
