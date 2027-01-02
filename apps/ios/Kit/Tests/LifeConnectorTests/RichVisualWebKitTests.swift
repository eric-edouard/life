import Foundation
import LifeNavigation
import LifeWebPreview
import LifeWire
import Network
import Testing
#if canImport(AppKit) && canImport(WebKit)
    import AppKit
    import Synchronization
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

        // Metrics payload (`{ h, ox }`) + post-paint `<4 pt` jitter filter.
        #expect(
            RichVisualWebKit.validatedMetrics(from: ["h": 260, "ox": true])
                == RichVisualWebKit.LayoutMetrics(height: 260, overflowsHorizontally: true)
        )
        #expect(
            RichVisualWebKit.validatedMetrics(from: ["h": 260])
                == RichVisualWebKit.LayoutMetrics(height: 260, overflowsHorizontally: false)
        )
        #expect(RichVisualWebKit.validatedMetrics(from: ["h": -1, "ox": true]) == nil)
        #expect(RichVisualWebKit.shouldApplyPostPaintHeight(current: 300, next: 302, hasPainted: false))
        #expect(!RichVisualWebKit.shouldApplyPostPaintHeight(current: 300, next: 303, hasPainted: true))
        #expect(RichVisualWebKit.shouldApplyPostPaintHeight(current: 300, next: 304, hasPainted: true))
        // Crossing into or out of the maxHeight scrolling cap must always apply even if the clamped delta is <4 pt.
        #expect(
            RichVisualWebKit.shouldApplyPostPaintHeight(
                current: RichVisualWebKit.maxHeight - 2,
                next: RichVisualWebKit.maxHeight,
                hasPainted: true
            )
        )
        #expect(
            RichVisualWebKit.shouldApplyPostPaintHeight(
                current: RichVisualWebKit.maxHeight,
                next: RichVisualWebKit.maxHeight - 2,
                hasPainted: true
            )
        )

        let allowed: Set<String> = ["matter_aaaaaaaaaaaa", "msg:whatsapp|1"]
        #expect(
            RichVisualWebKit.validatedLifeRef(from: "life:matter_aaaaaaaaaaaa", allowedRefs: allowed)
                == "matter_aaaaaaaaaaaa"
        )
        #expect(RichVisualWebKit.validatedLifeRef(from: "life:matter_bbbbbbbbbbbb", allowedRefs: allowed) == nil)
        #expect(RichVisualWebKit.validatedLifeRef(from: "https://example.com", allowedRefs: allowed) == nil)
        #expect(RichVisualWebKit.validatedLifeRef(from: "life:", allowedRefs: allowed) == nil)

        // Consumer eligibility gate: non-chat consumers (allowsVisual == false) never render WebKit.
        #expect(!RichVisualWebKit.shouldRenderVisual(allowsVisual: false, failed: false))
        #expect(!RichVisualWebKit.shouldRenderVisual(allowsVisual: true, failed: true))
        #expect(RichVisualWebKit.shouldRenderVisual(allowsVisual: true, failed: false))
    }

    @MainActor
    @Test internal func richVisualLifecycleKeepsASlowVisualAndFallsBackOnSecondTermination() {
        var state = RichVisualLifecycle()
        state.markPainted()
        #expect(state.hasPainted)
        #expect(!state.failed)

        // First termination after successful initial paint reloads with a new generation (restarting the watchdog)
        // and clears `hasMeasuredHeight` so the reload waits for a real height before revealing.
        state.handleTermination()
        #expect(!state.failed)
        #expect(!state.hasPainted)
        #expect(!state.hasMeasuredHeight)
        #expect(state.reloadGeneration == 1)

        // Navigation finishing before a fresh height arrives after termination does not reveal prematurely.
        var recovered = RichVisualLifecycle()
        recovered.markPainted()
        recovered.handleTermination()
        recovered.markFinishedNavigation()
        #expect(!recovered.hasPainted)
        recovered.holdHeight(300)
        #expect(recovered.hasPainted)

        // A stale timeout from generation 0 says nothing about generation 1.
        state.handleTimeout(for: 0)
        #expect(!state.isSlow)

        // A slow generation 1 shows its fallback words but stays mounted, and a late paint still replaces them.
        state.handleTimeout(for: 1)
        #expect(state.isSlow)
        #expect(!state.failed)
        state.markPainted()
        #expect(state.hasPainted)

        // A page that never paints is given up on, so it stops running and its fallback words show in full.
        var hung = RichVisualLifecycle()
        hung.handleTimeout(for: 0)
        #expect(!hung.failed)
        hung.handleTimeout(for: 0, givesUp: true)
        #expect(hung.failed)
        state.handleTimeout(for: 1, givesUp: true)
        #expect(!state.failed)

        // Second termination after a recovery also falls back immediately.
        var twice = RichVisualLifecycle()
        twice.markPainted()
        twice.handleTermination()
        twice.markPainted()
        twice.handleTermination()
        #expect(twice.failed)

        // Height + navigation synchronization: navigation finishing before first height never reveals an unmeasured void.
        var navFirst = RichVisualLifecycle()
        navFirst.resetForNewHTML(hasCachedHeight: false)
        navFirst.markFinishedNavigation()
        #expect(!navFirst.hasPainted)
        navFirst.holdHeight(300)
        #expect(navFirst.hasPainted)
        // A page that fills itself late still has its height to keep.
        #expect(navFirst.heldHeight == 300)

        // Reverse order: height arriving before GPU commit waits for navigation finish before revealing.
        var heightFirst = RichVisualLifecycle()
        heightFirst.resetForNewHTML(hasCachedHeight: false)
        heightFirst.holdHeight(300)
        #expect(!heightFirst.hasPainted)
        heightFirst.markFinishedNavigation()
        #expect(heightFirst.hasPainted)

        // Cached height allows immediate reveal on navigation commit; missing height still trips watchdog timeout.
        var cached = RichVisualLifecycle()
        cached.resetForNewHTML(hasCachedHeight: true)
        cached.markFinishedNavigation()
        #expect(cached.hasPainted)

        var stalledHeight = RichVisualLifecycle()
        stalledHeight.resetForNewHTML(hasCachedHeight: false)
        stalledHeight.markFinishedNavigation()
        stalledHeight.handleTimeout(for: 0)
        #expect(stalledHeight.isSlow)
        #expect(!stalledHeight.failed)
    }

    @MainActor
    @Test internal func richVisualKeepsTheLastHeightReportedBeforeItsPaint() {
        // The page reports 120 while it builds itself, then its real 600: the row moves once, at the paint, to 600.
        for hasCachedHeight in [true, false] {
            var state = RichVisualLifecycle()
            state.resetForNewHTML(hasCachedHeight: hasCachedHeight)
            state.holdHeight(120)
            state.holdHeight(600)
            #expect(!state.hasPainted)
            state.markFinishedNavigation()
            #expect(state.hasPainted)
            #expect(state.heldHeight == 600)
            state.dropHeldHeight()
            #expect(state.heldHeight == nil)
            #expect(!state.hasMeasuredHeight)
            state.dropHeldHeight(hasCachedHeight: true)
            #expect(state.hasMeasuredHeight)
        }
    }

    @MainActor
    @Test internal func richVisualHeightStorePersistsPerWidthBucketEvictsLRUAndSurvivesCorruptDisk() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
            "life-height-store-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("heights.json")

        let foldedKey = RichVisualHeightStore.key(digest: "aaaa1111", width: 350, dynamicTypeName: "large")
        let unfoldedKey = RichVisualHeightStore.key(digest: "aaaa1111", width: 700, dynamicTypeName: "large")

        let writer = RichVisualHeightStore(fileURL: fileURL, capacity: 3)
        writer.store(310, for: foldedKey, digest: "aaaa1111")
        writer.store(215, for: unfoldedKey, digest: "aaaa1111")
        writer.flush()

        // Cold-launch reload restores both folded and unfolded buckets deterministically.
        let reloaded = RichVisualHeightStore(fileURL: fileURL, capacity: 3)
        #expect(reloaded.exactHeight(for: foldedKey) == 310)
        #expect(reloaded.exactHeight(for: unfoldedKey) == 215)
        // A never-seen Dynamic Type has nil exactHeight (forcing fresh measurement) but falls back via bounded LRU.
        let xlKey = RichVisualHeightStore.key(digest: "aaaa1111", width: 700, dynamicTypeName: "xxLarge")
        #expect(reloaded.exactHeight(for: xlKey) == nil)
        #expect(reloaded.height(for: xlKey, digest: "aaaa1111") == 215)

        // LRU eviction bounds both exact and fallback lookups to `capacity`.
        reloaded.store(180, for: "bbbb:352:large", digest: "bbbb")
        reloaded.store(190, for: "cccc:352:large", digest: "cccc")
        reloaded.store(200, for: "dddd:352:large", digest: "dddd")
        #expect(reloaded.count == 3)
        #expect(reloaded.exactHeight(for: foldedKey) == nil)
        #expect(reloaded.height(for: foldedKey, digest: "aaaa1111") == nil)

        // Corrupt JSON on disk fails soft to an empty store without crashing.
        try Data("not valid json".utf8).write(to: fileURL)
        let corrupt = RichVisualHeightStore(fileURL: fileURL, capacity: 3)
        #expect(corrupt.count == 0)
    }

    @Test internal func matterEvidenceSourceDecodesOptionalVoiceClipAudio() throws {
        let withAudioJSON = """
            {
              "at": "2026-12-21T10:00:00Z",
              "channel": "voice",
              "quote": "Let's ship the play button",
              "ref": "11111111-1111-4111-8111-111111111111:3@2026-12-21T10:00:00Z",
              "audio": { "jobId": "11111111-1111-4111-8111-111111111111", "start": 12.2, "end": 18.4 }
            }
            """
        let withoutAudioJSON = """
            {
              "at": "2026-12-21T10:00:00Z",
              "channel": "whatsapp",
              "quote": "Sounds good",
              "ref": "msg:whatsapp|1"
            }
            """
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let voice = try decoder.decode(Matter.EvidenceSource.self, from: Data(withAudioJSON.utf8))
        #expect(voice.audio?.jobId == "11111111-1111-4111-8111-111111111111")
        #expect(voice.audio?.start == 12.2)
        #expect(voice.audio?.end == 18.4)
        let chat = try decoder.decode(Matter.EvidenceSource.self, from: Data(withoutAudioJSON.utf8))
        #expect(chat.audio == nil)
    }

    @MainActor
    private final class VisualIsolationDelegate: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var heights: [CGFloat] = []
        var metrics: [RichVisualWebKit.LayoutMetrics] = []
        var links: [String] = []
        var cancelledNavigations: [String] = []
        var popupRequests = 0
        var allowedRefs: Set<String>
        private(set) var didFinishLoad = false

        init(allowedRefs: Set<String>) {
            self.allowedRefs = allowedRefs
            super.init()
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == RichVisualWebKit.heightHandlerName,
                let m = RichVisualWebKit.validatedMetrics(from: message.body)
            {
                metrics.append(m)
                heights.append(m.height)
            } else if message.name == RichVisualWebKit.linkHandlerName,
                let bareRef = RichVisualWebKit.validatedLifeRef(from: message.body, allowedRefs: allowedRefs)
            {
                links.append(bareRef)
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

        func webView(_: WKWebView, didFinish _: WKNavigation?) {
            didFinishLoad = true
        }

        func waitUntilReady(
            in webView: WKWebView,
            readyExpression: String,
            timeout: Duration = .seconds(10)
        ) async throws -> Bool {
            let deadline = ContinuousClock.now + timeout
            while ContinuousClock.now < deadline {
                if didFinishLoad,
                    let ready = try await webView.evaluateJavaScript(readyExpression) as? Bool,
                    ready
                {
                    return true
                }
                try await Task.sleep(for: .milliseconds(50))
            }
            return false
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    /// Thread-safe counter for TCP/HTTP and UDP packets arriving at local loopback probes.
    private final class LoopbackPacketCounter: Sendable {
        private struct Counts {
            var tcpConnections = 0
            var udpPackets = 0
        }

        private let counts = Mutex(Counts())

        var tcpConnections: Int { counts.withLock { $0.tcpConnections } }
        var udpPackets: Int { counts.withLock { $0.udpPackets } }

        func recordTCP() { counts.withLock { $0.tcpConnections += 1 } }
        func recordUDP() { counts.withLock { $0.udpPackets += 1 } }
    }

    private final class OnceFlag: Sendable {
        private let done = Mutex(false)

        func claim() -> Bool {
            done.withLock { isDone in
                guard !isDone else { return false }
                isDone = true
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

        let loaded = try await delegate.waitUntilReady(
            in: webView,
            readyExpression: "window.__results?.localJs === 'ok'"
        )
        try #require(loaded, "Timed out waiting for rich-visual isolation test document to finish loading")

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

    @MainActor
    @Test internal func richVisualWebKitReportsHorizontalOverflowForWideContent() async throws {
        let ruleList = try #require(
            await RichVisualWebKit.compileBlockingRules(identifier: "life-rich-visual-overflow-\(UUID().uuidString)")
        )
        let delegate = VisualIsolationDelegate(allowedRefs: [])
        let config = RichVisualWebKit.makeConfiguration(
            contentRuleList: ruleList,
            heightHandler: delegate,
            linkHandler: delegate
        )
        let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 320, height: 200), configuration: config)
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate

        let html = RichVisualWebKit.wrappedHTML(
            fragment: #"<table id="wide" style="width:900px"><tr><td>Col 1</td><td>Col 2</td></tr></table>"#,
            isDark: false
        )
        webView.loadHTMLString(html, baseURL: nil)
        let loaded = try await delegate.waitUntilReady(
            in: webView,
            readyExpression: "document.getElementById('wide') !== null"
        )
        try #require(loaded)
        try await Task.sleep(for: .milliseconds(150))
        #expect(delegate.metrics.contains { $0.overflowsHorizontally })
    }

    @MainActor
    @Test internal func richVisualMeasurementReturnsHeightAtItsWidthAndGivesUpOnAHungScript() async throws {
        let ruleList = try #require(
            await RichVisualWebKit.compileBlockingRules(identifier: "life-rich-visual-measure-\(UUID().uuidString)")
        )
        func height(_ fragment: String, width: CGFloat, timeout: Duration = .seconds(10)) async -> CGFloat? {
            await RichVisualMeasurement.height(
                document: RichVisualWebKit.wrappedHTML(fragment: fragment, isDark: false),
                width: width, viewportHeight: 460, ruleList: ruleList, timeout: timeout)
        }
        // Two 200 pt tiles stack in a narrow column and share a row in a wide one; content a script adds counts too.
        let tile = "<div style='display:inline-block;vertical-align:top;width:200px;height:100px'></div>"
        let wrapping = "<div style='font-size:0;line-height:0'>\(tile)\(tile)</div>"
        #expect(await height(wrapping, width: 320) == 200)
        #expect(await height(wrapping, width: 700) == 100)
        let scripted =
            "<div id='s'></div><script>document.getElementById('s').style.height='730px'</script>"
        #expect(await height(scripted, width: 320) == 730)
        #expect(await height("<script>while (true) {}</script>", width: 320, timeout: .seconds(1)) == nil)
    }

    /// A card's rules for bare `div`, `body` or `*` lay out its own rows, never Life's shell around them.
    @MainActor
    @Test internal func richVisualFragmentRulesNeverLayOutTheShell() async throws {
        let ruleList = try #require(
            await RichVisualWebKit.compileBlockingRules(identifier: "life-rich-visual-shell-\(UUID().uuidString)")
        )
        let block = "<section style='height:100px;margin:0'></section>"
        // Three stacked blocks and one row of two: 400 pt, whatever the card's rules say of bare elements.
        let fragment = "\(block)\(block)<div>\(block)\(block)</div>\(block)"
        let rules = [
            "div{display:flex;justify-content:space-evenly;align-items:center}section{width:98px}",
            "*{display:grid}body{display:flex}html{display:flex}div{display:flex}style{display:none}",
            "body>*{display:flex}div{display:flex}",
        ]
        for rule in rules {
            for width in [250, 390] as [CGFloat] {
                let height = await RichVisualMeasurement.height(
                    document: RichVisualWebKit.wrappedHTML(
                        fragment: "<style>\(rule)</style>\(fragment)", isDark: false),
                    width: width, viewportHeight: 460, ruleList: ruleList, timeout: .seconds(10))
                #expect(height == 400, "\(rule) at \(width)")
            }
        }
    }

    @MainActor
    @Test internal func richVisualWebKitDeliversGenuineTrustedClickOnValidatedRef() async throws {
        let ruleList = try #require(
            await RichVisualWebKit.compileBlockingRules(identifier: "life-rich-visual-click-\(UUID().uuidString)")
        )
        let delegate = VisualIsolationDelegate(allowedRefs: ["matter_aaaaaaaaaaaa"])
        let config = RichVisualWebKit.makeConfiguration(
            contentRuleList: ruleList,
            heightHandler: delegate,
            linkHandler: delegate
        )
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 160),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 320, height: 160), configuration: config)
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate
        window.contentView = webView

        let html = RichVisualWebKit.wrappedHTML(
            fragment:
                #"<a id="t" href="life:matter_aaaaaaaaaaaa" style="display:block;width:320px;height:160px">Open</a>"#,
            isDark: false
        )
        webView.loadHTMLString(html, baseURL: nil)
        let loaded = try await delegate.waitUntilReady(
            in: webView,
            readyExpression: "document.getElementById('t') !== null"
        )
        try #require(loaded, "Timed out waiting for rich-visual trusted-click test document to finish loading")

        // Synthetic click must still be ignored.
        _ = try await webView.evaluateJavaScript("document.getElementById('t').click(); true;")
        try await Task.sleep(for: .milliseconds(150))
        #expect(delegate.links.isEmpty)

        // Genuine trusted NSEvent click must deliver the validated bare ref through .defaultClient's lifeLink bridge.
        let point = NSPoint(x: 100, y: 80)
        if let down = NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: point,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 1,
            clickCount: 1,
            pressure: 1
        ),
            let up = NSEvent.mouseEvent(
                with: .leftMouseUp,
                location: point,
                modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime + 0.02,
                windowNumber: window.windowNumber,
                context: nil,
                eventNumber: 2,
                clickCount: 1,
                pressure: 0
            )
        {
            webView.mouseDown(with: down)
            webView.mouseUp(with: up)
        }
        try await Task.sleep(for: .milliseconds(350))
        #expect(delegate.links == ["matter_aaaaaaaaaaaa"])
    }
#endif

@Test internal func lossyVisualDecodesValidMalformedOversizedAndNormalizesRefs() throws {
    struct Envelope: Decodable {
        @LifeBlock.LossyVisual var visual: LifeBlock.Visual?
    }

    let valid = try JSONDecoder().decode(
        Envelope.self,
        from: Data(
            """
            {"visual":{"html":"<div class='card'>€600</div>","fallback":"€600","refs":["life:matter_aaaaaaaaaaaa","msg:whatsapp|1"]}}
            """.utf8)
    )
    #expect(valid.visual?.html == "<div class='card'>€600</div>")
    #expect(valid.visual?.fallback == "€600")
    #expect(valid.visual?.refs == ["matter_aaaaaaaaaaaa", "msg:whatsapp|1"])

    let absent = try JSONDecoder().decode(Envelope.self, from: Data("{}".utf8))
    #expect(absent.visual == nil)

    let malformed = try JSONDecoder().decode(Envelope.self, from: Data(#"{"visual":123}"#.utf8))
    #expect(malformed.visual == nil)

    let oversized = try JSONDecoder().decode(
        Envelope.self,
        from: Data(
            """
            {"visual":{"html":"\(String(repeating: "a", count: 64_001))","fallback":"ok"}}
            """.utf8)
    )
    #expect(oversized.visual == nil)
}

@Test internal func requestForOwnerVisualDraftAndHandEditSuppression() throws {
    let baseJSON = """
        {
          "ref": "dec_aaaaaaaaaaaa",
          "kind": "request",
          "group": "agent question",
          "asker": "agent",
          "title": "Check bonus",
          "question": "Send this correction before signing?",
          "context": "Four employees at €150 each.",
          "cardVersion": "0123456789abcdef",
          "clips": [],
          "likelyPeople": [],
          "links": [],
          "ridesOn": {"matterIds": [], "matters": 0, "observations": 0, "pages": 0},
          "options": [
            {"id": "send", "label": "Send reply", "outgoing": true},
            {"id": "drop", "label": "Drop it", "plainNo": true}
          ],
          "draft": {"to": "Helene", "channel": "mail", "text": "Bonjour Madame"},
          "visual": {
            "html": "<div class='card'>€600</div>",
            "fallback": "4 x €150 = €600",
            "refs": ["life:matter_aaaaaaaaaaaa"]
          }
        }
        """
    let card = try JSONDecoder().decode(RequestForOwner.self, from: Data(baseJSON.utf8))
    #expect(card.visual?.html == "<div class='card'>€600</div>")
    #expect(card.visual?.refs == ["matter_aaaaaaaaaaaa"])
    #expect(card.activeVisual != nil)
    #expect(!card.hasMatterEndingOption)

    let editedJSON = baseJSON.replacingOccurrences(
        of: #""cardVersion": "0123456789abcdef","#,
        with: #""cardVersion": "0123456789abcdef", "changed": ["edit:hand"],"#
    )
    let edited = try JSONDecoder().decode(RequestForOwner.self, from: Data(editedJSON.utf8))
    #expect(edited.visual != nil)
    #expect(edited.activeVisual == nil)
}

@Test internal func lifeLinkReadDecodesVisualRefAndFailsClosedOnMissingOrMalformed() {
    #expect(LifeRef("visual:42").kind == .visual)
    #expect(LifeRef("visual:42:1").kind == .visual)
    #expect(LifeRef("visual:0").kind != .visual)

    let validJSON =
        #"{"kind":"visual","visual":{"html":"<div class='card'>€32</div>","fallback":"€32 spent","refs":["life:matter_aaaaaaaaaaaa"]}}"#
    let decoded = LifeLinkRead(validJSON, ref: "visual:42")
    if case .visual(let visual) = decoded {
        #expect(visual.html == "<div class='card'>€32</div>")
        #expect(visual.fallback == "€32 spent")
        #expect(visual.refs == ["matter_aaaaaaaaaaaa"])
    } else {
        Issue.record("Expected .visual for valid visual:42 payload")
    }

    // Deleted/missing server response after a prior fetch decodes as .text (isMissing) — never stale .visual.
    let deleted = LifeLinkRead("(visual not found)", ref: "visual:42")
    if case .visual = deleted {
        Issue.record("Deleted visual ref must not decode as .visual")
    }

    // Non-visual ref must never decode as .visual even if its JSON contains a visual envelope.
    let wrongRef = LifeLinkRead(validJSON, ref: "msg:whatsapp|1")
    if case .visual = wrongRef {
        Issue.record("Non-visual ref must never decode as .visual")
    }

    // Stale cached visual must be suppressed when refresh transitions to .failed.
    #expect(LifeLinkRead.shownValue(decoded, isFailed: false, ref: "visual:42") == decoded)
    #expect(LifeLinkRead.shownValue(decoded, isFailed: true, ref: "visual:42") == nil)
    #expect(LifeLinkRead.shownValue(.text("kept"), isFailed: true, ref: "msg:whatsapp|1") == .text("kept"))
}

@Test internal func matterCustomDecoderDecodesVisualAndSuppressesWhenClosed() throws {
    let openJSON = """
        {
          "id": "matter_aaaaaaaaaaaa",
          "name": "Bloom Phase 1",
          "status": "moving",
          "lifecycle": "open",
          "control": "life",
          "steps": [],
          "agents": [],
          "requestsForOwner": [],
          "visual": {
            "html": "<div class='card'>0 errors</div>",
            "fallback": "0 errors",
            "refs": ["life:msg:whatsapp|ok"]
          }
        }
        """
    let openMatter = try JSONDecoder().decode(Matter.self, from: Data(openJSON.utf8))
    #expect(openMatter.visual?.html == "<div class='card'>0 errors</div>")
    #expect(openMatter.visual?.refs == ["msg:whatsapp|ok"])
    #expect(openMatter.activeVisual != nil)

    let closedJSON = openJSON.replacingOccurrences(of: #""lifecycle": "open""#, with: #""lifecycle": "closed""#)
    let closedMatter = try JSONDecoder().decode(Matter.self, from: Data(closedJSON.utf8))
    #expect(closedMatter.visual != nil)
    #expect(closedMatter.activeVisual == nil)
}
