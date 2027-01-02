import Foundation
import LifeNavigation
import LifeWebPreview
import LifeWire
import Testing
import Wire
#if canImport(AppKit) && canImport(WebKit)
    import AppKit
    import WebKit
#endif

private func hostEscapeHTML(_ raw: String) -> String {
    raw
        .replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;")
        .replacingOccurrences(of: ">", with: "&gt;")
        .replacingOccurrences(of: "\"", with: "&quot;")
        .replacingOccurrences(of: "'", with: "&#39;")
}

private func makeHostWrapper(title: String, sandbox: String, innerDocument: String) -> String {
    let escapedTitle = hostEscapeHTML(title)
    let escapedSrcdoc = hostEscapeHTML(innerDocument)
    return """
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8"><title>\(escapedTitle)</title></head>
        <body><div class="life-shell">
        <iframe class="life-frame" title="\(escapedTitle)" sandbox="\(sandbox)" referrerpolicy="no-referrer" srcdoc="\(escapedSrcdoc)"></iframe>
        </div></body></html>
        """
}

private func makePayload(
    title: String,
    format: String,
    sandbox: String,
    innerDocument: String,
    overrideDocumentDigest: String? = nil
) throws -> ArtifactPreviewPayload {
    let wrapper = makeHostWrapper(title: title, sandbox: sandbox, innerDocument: innerDocument)
    let documentDigest = overrideDocumentDigest ?? sha256Hex(Data(innerDocument.utf8))
    let wrapperDigest = sha256Hex(Data(wrapper.utf8))
    let manifestDigest = sha256Hex(Data("\(wrapperDigest):\(documentDigest)".utf8))
    let raw: [String: Any] = [
        "artifactId": "art_0123456789abcdef",
        "revisionId": "rev_fedcba9876543210",
        "title": title,
        "format": format,
        "digest": manifestDigest,
        "wrapperDigest": wrapperDigest,
        "documentDigest": documentDigest,
        "bytes": wrapper.utf8.count,
        "warnings": [String](),
    ]
    let manifest = try JSONDecoder().decode(
        ArtifactPreviewManifest.self,
        from: JSONSerialization.data(withJSONObject: raw)
    )
    return ArtifactPreviewPayload(manifest: manifest, wrapperHTML: wrapper, verifiedDigest: manifestDigest)
}

@Test internal func artifactPreviewPrepareExtractsHostSrcdocVerifiesDigestAndPreservesSnapshot() throws {
    let innerDocument = """
        <!doctype html>
        <html lang="en">
        <head>
        <meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; script-src &#39;none&#39;">
        <title>Sandbox &amp; srcdoc Guide</title>
        <style>body { font-family: 'Segoe UI', sans-serif; }</style>
        </head>
        <body><p>Use sandbox="allow-scripts" and &lt;code&gt;srcdoc&lt;/code&gt; carefully &amp;amp; cleanly.</p></body>
        </html>
        """
    let title = "Sandbox srcdoc=\"trap\" & 'quotes'"
    let payload = try makePayload(title: title, format: "markdown", sandbox: "", innerDocument: innerDocument)

    let prepared = try #require(ArtifactPreviewSecurity.prepare(payload))
    #expect(String(data: prepared.documentData, encoding: .utf8) == innerDocument)
    #expect(!prepared.sandboxAllowsScripts)
    #expect(payload.wrapperHTML.contains("srcdoc=\""))
    #expect(!payload.wrapperHTML.contains(ArtifactPreviewScheme.contentURLString))
    #expect(prepared.outerHTML.contains("title=\"\(hostEscapeHTML(title))\""))
    #expect(prepared.outerHTML.contains("src=\"\(ArtifactPreviewScheme.contentURLString)\""))
    #expect(!prepared.outerHTML.contains("srcdoc=\"&lt;!doctype"))

    let badDigest = try makePayload(
        title: title,
        format: "markdown",
        sandbox: "",
        innerDocument: innerDocument,
        overrideDocumentDigest: sha256Hex(Data("wrong".utf8))
    )
    #expect(ArtifactPreviewSecurity.prepare(badDigest) == nil)

    let markdownScripts = try makePayload(
        title: "Markdown",
        format: "markdown",
        sandbox: "allow-scripts",
        innerDocument: innerDocument
    )
    #expect(ArtifactPreviewSecurity.prepare(markdownScripts) == nil)
}

#if canImport(AppKit) && canImport(WebKit)
    @MainActor
    private final class PreviewProbeDelegate: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        enum FrameKind: Equatable {
            case main
            case subframe
            case popup
        }

        struct NavigationRecord: Equatable {
            let url: String
            let frame: FrameKind
            let allowed: Bool
            let jsAllowed: Bool
        }

        let allowsPageScripts: Bool
        var navigations: [NavigationRecord] = []

        init(allowsPageScripts: Bool) {
            self.allowsPageScripts = allowsPageScripts
            super.init()
        }

        private var messageContinuation: CheckedContinuation<String, Never>?
        private var bufferedMessage: String?

        func waitForMessage(timeoutSeconds: Double = 5) async -> String {
            if let buffered = bufferedMessage {
                bufferedMessage = nil
                return buffered
            }
            return await withCheckedContinuation { continuation in
                messageContinuation = continuation
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(timeoutSeconds))
                    guard let self, let pending = messageContinuation else { return }
                    messageContinuation = nil
                    pending.resume(returning: "")
                }
            }
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            let text = String(describing: message.body)
            if let pending = messageContinuation {
                messageContinuation = nil
                pending.resume(returning: text)
            } else {
                bufferedMessage = text
            }
        }

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            preferences: WKWebpagePreferences
        ) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
            await Task.yield()
            // Seed true to prove ArtifactPreviewWebKit.decidePolicy decides it alone.
            preferences.allowsContentJavaScript = true
            let (policy, updated) = ArtifactPreviewWebKit.decidePolicy(
                for: navigationAction, preferences: preferences, allowsPageScripts: allowsPageScripts)
            let frame: FrameKind =
                if let target = navigationAction.targetFrame {
                    target.isMainFrame ? .main : .subframe
                } else {
                    .popup
                }
            navigations.append(
                NavigationRecord(
                    url: navigationAction.request.url?.absoluteString ?? "",
                    frame: frame,
                    allowed: policy == .allow,
                    jsAllowed: updated.allowsContentJavaScript
                )
            )
            return (policy, updated)
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    private final class StubURLSchemeTask: NSObject, WKURLSchemeTask {
        let request: URLRequest
        var receivedResponse: URLResponse?
        var receivedData = Data()
        var finished = false
        var failedError: (any Error)?

        init(request: URLRequest) {
            self.request = request
            super.init()
        }

        func didReceive(_ response: URLResponse) { receivedResponse = response }
        func didReceive(_ data: Data) { receivedData.append(data) }
        func didFinish() { finished = true }
        func didFailWithError(_ error: any Error) { failedError = error }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    @MainActor
    private func withProbeWebView(
        ruleSuffix: String,
        prepared: PreparedArtifactPreview,
        allowsPageScripts: Bool,
        probeScript: String,
        body: (WKWebView, PreviewProbeDelegate) async throws -> Void
    ) async throws {
        _ = NSApplication.shared
        let ruleID = "\(ArtifactContentBlocking.identifier).\(ruleSuffix)"
        let rules = try #require(await ArtifactPreviewWebKit.compileBlockingRules(identifier: ruleID))
        let config = ArtifactPreviewWebKit.makeConfiguration(
            documentData: prepared.documentData,
            contentRuleList: rules,
            allowsPageScripts: allowsPageScripts
        )
        let probe = PreviewProbeDelegate(allowsPageScripts: allowsPageScripts)
        config.userContentController.add(probe, contentWorld: .defaultClient, name: "probe")
        config.userContentController.addUserScript(
            WKUserScript(
                source: probeScript, injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: .defaultClient)
        )
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 600), configuration: config)
        webView.navigationDelegate = probe
        let window = NSWindow(contentRect: webView.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = webView
        window.orderBack(nil)
        do {
            try await body(webView, probe)
        } catch {
            webView.stopLoading()
            webView.navigationDelegate = nil
            config.userContentController.removeScriptMessageHandler(forName: "probe", contentWorld: .defaultClient)
            window.contentView = nil
            window.orderOut(nil)
            try? await WKContentRuleListStore.default()?.removeContentRuleList(forIdentifier: ruleID)
            throw error
        }
        webView.stopLoading()
        webView.navigationDelegate = nil
        config.userContentController.removeScriptMessageHandler(forName: "probe", contentWorld: .defaultClient)
        window.contentView = nil
        window.orderOut(nil)
        try? await WKContentRuleListStore.default()?.removeContentRuleList(forIdentifier: ruleID)
    }

    @Suite(.serialized)
    @MainActor
    internal struct ArtifactPreviewWebKitTests {
        @Test internal func artifactPreviewSchemeHandlerServesOnlyExactInMemoryDocument() throws {
            let expected = Data("<p>ok</p>".utf8)
            let handler = ArtifactPreviewSchemeHandler(documentData: expected)
            let webView = WKWebView(frame: .zero)

            let okTask = StubURLSchemeTask(
                request: URLRequest(url: try #require(URL(string: ArtifactPreviewScheme.contentURLString)))
            )
            handler.webView(webView, start: okTask)
            #expect(okTask.finished && okTask.failedError == nil && okTask.receivedData == expected)
            #expect(okTask.receivedResponse?.mimeType == "text/html")

            var postRequest = URLRequest(url: try #require(URL(string: ArtifactPreviewScheme.contentURLString)))
            postRequest.httpMethod = "POST"
            let postTask = StubURLSchemeTask(request: postRequest)
            handler.webView(webView, start: postTask)
            #expect(!postTask.finished && postTask.failedError != nil)

            for disallowed in [
                "life-preview://local/other",
                "life-preview://local/content?x=1",
                "life-preview://evil/content",
                "https://example.com/content",
            ] {
                let task = StubURLSchemeTask(request: URLRequest(url: try #require(URL(string: disallowed))))
                handler.webView(webView, start: task)
                #expect(!task.finished && task.receivedData.isEmpty && task.failedError != nil)
            }
        }

        @Test internal func artifactPreviewRunsAnHTMLDraftsOwnScriptsWithNoWayOut() async throws {
            let innerDocument = """
                <!doctype html><meta charset="utf-8">
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
                <title>Paddle</title><canvas id="c"></canvas><script>
                (async () => {
                  const r = [self.origin, !!c.getContext("2d"), typeof RTCPeerConnection, new AudioContext().state];
                  try { localStorage.length; r.push("stored"); } catch { r.push("no storage"); }
                  try { await fetch("https://example.com/"); r.push("fetched"); } catch { r.push("no fetch"); }
                  r.push(await new Promise((done) => {
                    const i = new Image(); i.onload = () => done("image"); i.onerror = () => done("no image");
                    i.src = "https://example.com/x.png";
                  }));
                  try { top.location = "https://example.com/top"; } catch {}
                  location.href = "https://example.com/self";
                  setTimeout(() => { document.documentElement.dataset.result = r.join(","); }, 200);
                })();
                </script>
                """
            let payload = try makePayload(
                title: "Paddle", format: "html", sandbox: "allow-scripts", innerDocument: innerDocument)
            let prepared = try #require(ArtifactPreviewSecurity.prepare(payload))
            let probeScript = """
                (() => {
                  if (!document.getElementById("c")) return;
                  const timer = setInterval(() => {
                    const result = document.documentElement.dataset.result;
                    if (!result) return;
                    clearInterval(timer);
                    window.webkit.messageHandlers.probe.postMessage(document.URL + "|" + result);
                  }, 50);
                })();
                """
            try await withProbeWebView(
                ruleSuffix: "html.test",
                prepared: prepared,
                allowsPageScripts: true,
                probeScript: probeScript
            ) { webView, probe in
                webView.loadHTMLString(prepared.outerHTML, baseURL: nil)
                let message = await probe.waitForMessage()
                #expect(
                    message
                        == "life-preview://local/content|null,true,undefined,suspended,no storage,no fetch,no image")
                #expect(
                    probe.navigations.contains(.init(url: "about:blank", frame: .main, allowed: true, jsAllowed: false))
                )
                #expect(
                    probe.navigations.filter(\.allowed).allSatisfy {
                        ["about:blank", ArtifactPreviewScheme.contentURLString].contains($0.url)
                    })
            }
        }

        @Test internal func artifactPreviewMarkdownRendersInSandboxedSubframeAndGuardsSubframePolicy() async throws {
            let innerDocument = """
                <!doctype html><html lang="en"><head><meta charset="utf-8">
                <meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; script-src &#39;none&#39;">
                <title>Sandbox Notes</title></head>
                <body><main><h1>Kyoto Plan</h1><p>Keep the sandbox offline &amp; quiet.</p></main></body></html>
                """
            let payload = try makePayload(
                title: "Sandbox Notes", format: "markdown", sandbox: "", innerDocument: innerDocument)
            let prepared = try #require(ArtifactPreviewSecurity.prepare(payload))
            #expect(!prepared.sandboxAllowsScripts)

            let probeScript = """
                (() => {
                  const h1 = document.querySelector("h1"), p = document.querySelector("p");
                  if (!h1 || !p) return;
                  window.webkit.messageHandlers.probe.postMessage(document.URL + "|" + h1.textContent + "|" + p.textContent);
                })();
                """
            try await withProbeWebView(
                ruleSuffix: "md.test",
                prepared: prepared,
                allowsPageScripts: false,
                probeScript: probeScript
            ) { webView, probe in
                webView.loadHTMLString(prepared.outerHTML, baseURL: nil)
                let message = await probe.waitForMessage()
                #expect(message == "life-preview://local/content|Kyoto Plan|Keep the sandbox offline & quiet.")

                // Main frame must never load life-preview://local/content directly (outside sandboxed iframe).
                let directURL = try #require(URL(string: ArtifactPreviewScheme.contentURLString))
                webView.load(URLRequest(url: directURL))
                try await Task.sleep(for: .milliseconds(250))

                // Subframe must never load another path on the private scheme.
                webView.loadHTMLString(
                    "<!doctype html><html><body><iframe sandbox=\"\" src=\"life-preview://local/other\"></iframe></body></html>",
                    baseURL: nil
                )
                try await Task.sleep(for: .milliseconds(250))

                #expect(probe.navigations.allSatisfy { !$0.jsAllowed })
                #expect(
                    probe.navigations.contains(
                        .init(
                            url: ArtifactPreviewScheme.contentURLString, frame: .main, allowed: false, jsAllowed: false)
                    )
                )
                #expect(
                    probe.navigations.contains(
                        .init(url: "life-preview://local/other", frame: .subframe, allowed: false, jsAllowed: false)
                    )
                )
            }
        }
    }
#endif
