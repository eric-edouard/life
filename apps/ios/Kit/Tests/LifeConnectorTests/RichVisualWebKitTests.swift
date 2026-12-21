import Foundation
import LifeNavigation
import LifeWire
import Network
import Testing
#if canImport(AppKit) && canImport(WebKit)
    import AppKit
    import WebKit
#endif

@Test internal func visualBlockParsingRespectsClosedFencesAndUTF8ByteLimits() {
    let validJSON =
        #"{"html":"<div class=\"card\">Hi</div>","fallback":"Hi","title":"Card","refs":["life:matter_aaaaaaaaaaaa"]}"#
    let closed = "Intro\n```life:visual\n\(validJSON)\n```\nOutro"
    let parts = AnswerPart.parts(of: closed)
    #expect(parts.count == 3)
    if case .block(.visual(let v)) = parts[1] {
        #expect(v.html == #"<div class="card">Hi</div>"#)
        #expect(v.fallback == "Hi")
        #expect(v.title == "Card")
        #expect(v.refs == ["matter_aaaaaaaaaaaa"])
    } else {
        Issue.record("Expected visual block")
    }

    // Unclosed visual fence must NEVER execute or parse.
    let unclosed = "Intro\n```life:visual\n\(validJSON)"
    #expect(AnswerPart.parts(of: unclosed) == [.markdown("Intro")])

    // Oversized UTF-8 HTML (multi-byte characters exceeding 64,000 UTF-8 bytes) must be rejected.
    let bigEmojiHTML = String(repeating: "😀", count: 16_001)  // 64,004 UTF-8 bytes
    let bigJSON = #"{"html":"\#(bigEmojiHTML)","fallback":"Too big"}"#
    #expect(LifeBlock(kind: "visual", json: Data(bigJSON.utf8)) == nil)

    // Oversized UTF-8 fallback (> 1,000 UTF-8 bytes) must be rejected.
    let bigFallback = String(repeating: "é", count: 501)  // 1,002 UTF-8 bytes
    let bigFallbackJSON = #"{"html":"<p>ok</p>","fallback":"\#(bigFallback)"}"#
    #expect(LifeBlock(kind: "visual", json: Data(bigFallbackJSON.utf8)) == nil)

    // Missing fallback or malformed JSON must be rejected.
    #expect(LifeBlock(kind: "visual", json: Data(#"{"html":"<p>ok</p>"}"#.utf8)) == nil)
    #expect(LifeBlock(kind: "visual", json: Data("not json".utf8)) == nil)
}

#if canImport(AppKit) && canImport(WebKit)
    @MainActor
    @Test internal func richVisualWebKitHeightAndLinkValidationBounds() {
        #expect(RichVisualWebKit.validatedHeight(from: 10) == RichVisualWebKit.minHeight)
        #expect(RichVisualWebKit.validatedHeight(from: 99999) == RichVisualWebKit.maxHeight)
        #expect(RichVisualWebKit.validatedHeight(from: 220) == 220)
        #expect(RichVisualWebKit.validatedHeight(from: true) == nil)
        #expect(RichVisualWebKit.validatedHeight(from: -5) == nil)
        #expect(RichVisualWebKit.validatedHeight(from: Double.nan) == nil)
        #expect(RichVisualWebKit.validatedHeight(from: "220") == nil)

        let allowed: Set<String> = ["matter_aaaaaaaaaaaa", "msg:whatsapp|1"]
        #expect(
            RichVisualWebKit.validatedLifeURL(from: "life:matter_aaaaaaaaaaaa", allowedRefs: allowed)?.absoluteString
                == "life:matter_aaaaaaaaaaaa"
        )
        #expect(RichVisualWebKit.validatedLifeURL(from: "life:matter_bbbbbbbbbbbb", allowedRefs: allowed) == nil)
        #expect(RichVisualWebKit.validatedLifeURL(from: "https://example.com", allowedRefs: allowed) == nil)
        #expect(RichVisualWebKit.validatedLifeURL(from: "life:", allowedRefs: allowed) == nil)
    }

    @MainActor
    private final class VisualIsolationDelegate: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var heights: [CGFloat] = []
        var links: [URL] = []
        var cancelledNavigations: [String] = []
        var popupRequests = 0
        var allowedRefs: Set<String>

        init(allowedRefs: Set<String>) {
            self.allowedRefs = allowedRefs
            super.init()
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == RichVisualWebKit.heightHandlerName,
                let h = RichVisualWebKit.validatedHeight(from: message.body)
            {
                heights.append(h)
            } else if message.name == RichVisualWebKit.linkHandlerName,
                let url = RichVisualWebKit.validatedLifeURL(from: message.body, allowedRefs: allowedRefs)
            {
                links.append(url)
            }
        }

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            await Task.yield()
            let policy = RichVisualWebKit.decidePolicy(for: navigationAction)
            if policy == .cancel {
                cancelledNavigations.append(navigationAction.request.url?.absoluteString ?? "nil")
            }
            return policy
        }

        func webView(
            _: WKWebView,
            createWebViewWith _: WKWebViewConfiguration,
            for _: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            popupRequests += 1
            return nil
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    /// Thread-safe counter for TCP/HTTP and UDP packets arriving at local loopback probes.
    private final class LoopbackPacketCounter: @unchecked Sendable {
        private let lock = NSLock()
        private var _tcpConnections = 0
        private var _udpPackets = 0

        var tcpConnections: Int { lock.withLock { _tcpConnections } }
        var udpPackets: Int { lock.withLock { _udpPackets } }

        func recordTCP() { lock.withLock { _tcpConnections += 1 } }
        func recordUDP() { lock.withLock { _udpPackets += 1 } }
    }

    private final class OnceFlag: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        func claim() -> Bool {
            lock.withLock {
                guard !done else { return false }
                done = true
                return true
            }
        }
    }

    private func startTCPProbe(counter: LoopbackPacketCounter) async throws -> (NWListener, UInt16) {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: params)
        listener.newConnectionHandler = { conn in
            counter.recordTCP()
            conn.cancel()
        }
        let port: UInt16 = try await withCheckedThrowingContinuation { cont in
            let queue = DispatchQueue(label: "life.test.tcp-probe")
            let once = OnceFlag()
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if once.claim() { cont.resume(returning: listener.port?.rawValue ?? 0) }
                case .failed(let err):
                    if once.claim() { cont.resume(throwing: err) }
                default:
                    break
                }
            }
            listener.start(queue: queue)
        }
        return (listener, port)
    }

    private func startUDPProbe(counter: LoopbackPacketCounter) async throws -> (NWListener, UInt16) {
        let params = NWParameters.udp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: params)
        listener.newConnectionHandler = { conn in
            counter.recordUDP()
            conn.start(queue: DispatchQueue(label: "life.test.udp-conn"))
            conn.receiveMessage { _, _, _, _ in
                counter.recordUDP()
                conn.cancel()
            }
        }
        let port: UInt16 = try await withCheckedThrowingContinuation { cont in
            let queue = DispatchQueue(label: "life.test.udp-probe")
            let once = OnceFlag()
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if once.claim() { cont.resume(returning: listener.port?.rawValue ?? 0) }
                case .failed(let err):
                    if once.claim() { cont.resume(throwing: err) }
                default:
                    break
                }
            }
            listener.start(queue: queue)
        }
        return (listener, port)
    }

    @MainActor
    @Test internal func richVisualWebKitBlocksAllNetworkWebRTCSyntheticClicksAndBridgeForgery() async throws {
        let counter = LoopbackPacketCounter()
        let (tcpListener, tcpPort) = try await startTCPProbe(counter: counter)
        let (udpListener, udpPort) = try await startUDPProbe(counter: counter)
        defer {
            tcpListener.cancel()
            udpListener.cancel()
        }

        let ruleList = try #require(
            await RichVisualWebKit.compileBlockingRules(identifier: "life-rich-visual-test-\(UUID().uuidString)")
        )
        let delegate = VisualIsolationDelegate(allowedRefs: ["matter_aaaaaaaaaaaa"])
        let config = RichVisualWebKit.makeConfiguration(
            contentRuleList: ruleList,
            heightHandler: delegate,
            linkHandler: delegate
        )
        let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 375, height: 400), configuration: config)
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate

        let base = "http://127.0.0.1:\(tcpPort)"
        let fragment = """
            <style>
              @import url("\(base)/css-import");
              .bg { background-image: url("\(base)/css-bg"); height: 140px; }
            </style>
            <meta http-equiv="refresh" content="0;url=\(base)/meta-refresh">
            <link rel="prefetch" href="\(base)/prefetch">
            <div class="card bg">
              <img src="\(base)/img.png">
              <svg width="20" height="20"><image href="\(base)/svg.png" width="20" height="20"/></svg>
              <iframe src="\(base)/frame"></iframe>
              <form id="f" action="\(base)/form" method="post"><input name="x" value="1"></form>
              <a id="lifeA" href="life:matter_aaaaaaaaaaaa">Open matter</a>
            </div>
            <script>
              window.__results = {};
              const host = "127." + "0.0.1:\(tcpPort)";
              try { fetch("http://" + host + "/fetch").catch(() => {}); } catch (_) {}
              try { const x = new XMLHttpRequest(); x.open("GET", "http://" + host + "/xhr"); x.send(); } catch (_) {}
              try { new WebSocket("ws://" + host + "/ws"); } catch (_) {}
              try {
                const s = document.createElement("script");
                s.src = "http://" + host + "/dyn.js";
                document.body.appendChild(s);
              } catch (_) {}
              try { window.open("http://" + host + "/popup"); } catch (_) {}
              try { document.getElementById("f").submit(); } catch (_) {}
              // WebRTC ICE/STUN UDP attempt must be disabled.
              window.__results.rtcType = typeof window.RTCPeerConnection;
              window.__results.webkitRtcType = typeof window.webkitRTCPeerConnection;
              window.__results.mediaDevicesType = typeof navigator.mediaDevices;
              try {
                if (window.RTCPeerConnection) {
                  const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:\(udpPort)" }] });
                  pc.createDataChannel("x");
                  pc.createOffer().then(o => pc.setLocalDescription(o));
                }
              } catch (_) {}
              // Bridge forgery attempt from .page must fail (handlers live only in .defaultClient).
              window.__results.hasHeightBridge = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.lifeHeight);
              window.__results.hasLinkBridge = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.lifeLink);
              try { window.webkit.messageHandlers.lifeHeight.postMessage(1999); } catch (_) {}
              try { window.webkit.messageHandlers.lifeLink.postMessage("life:matter_aaaaaaaaaaaa"); } catch (_) {}
              // Synthetic anchor clicks & script-driven life: navigation must NEVER invoke native link handler.
              const a = document.getElementById("lifeA");
              a.click();
              a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
              try { window.location.href = "life:matter_aaaaaaaaaaaa"; } catch (_) {}
              // Local interactive JS still works.
              document.getElementById("lifeA").dataset.localJs = "ok";
              window.__results.localJs = document.getElementById("lifeA").dataset.localJs;
            </script>
            """

        let wrapped = RichVisualWebKit.wrappedHTML(fragment: fragment, isDark: true)
        webView.loadHTMLString(wrapped, baseURL: nil)

        // Wait for WebKit layout, ResizeObserver, and any attempted network/UDP probes to settle.
        try await Task.sleep(for: .milliseconds(900))

        let results = try await webView.evaluateJavaScript("window.__results") as? [String: Any]
        #expect(results?["localJs"] as? String == "ok")
        #expect(results?["rtcType"] as? String == "undefined")
        #expect(results?["webkitRtcType"] as? String == "undefined")
        #expect(results?["mediaDevicesType"] as? String == "undefined")
        #expect(results?["hasHeightBridge"] as? Bool == false)
        #expect(results?["hasLinkBridge"] as? Bool == false)

        // Zero TCP/HTTP requests and zero UDP ICE/STUN packets reached the loopback probes.
        #expect(counter.tcpConnections == 0)
        #expect(counter.udpPackets == 0)

        // Isolated .defaultClient ResizeObserver measured a real height (and NOT the forged 1999).
        #expect(!delegate.heights.isEmpty)
        #expect(!delegate.heights.contains(1999))

        // Synthetic anchor clicks & script location.href = "life:..." must NOT open any native link.
        #expect(delegate.links.isEmpty)

        // Script-driven navigation attempts (life:, form, meta refresh) were cancelled by WKNavigationDelegate.
        #expect(delegate.cancelledNavigations.contains { $0.hasPrefix("life:") })
    }
#endif
