#if canImport(WebKit)
    import Foundation
    import WebKit

    /// Deterministic lifecycle state for `RichVisualView`: synchronizes initial GPU paint with first height
    /// measurement (preventing empty-void layout shifts), supports one-retry Jetsam recovery, and enforces
    /// per-generation watchdog timeouts so a stalled visual shows its fallback words instead of staying blank.
    public struct RichVisualLifecycle: Equatable, Sendable {
        public private(set) var reloadGeneration = 0
        public private(set) var crashCount = 0
        public private(set) var hasFinishedNavigation = false
        public private(set) var hasMeasuredHeight = false
        public private(set) var hasPainted = false
        /// Still unpainted when the watchdog fired: its fallback words show in the room it keeps until it paints.
        public private(set) var isSlow = false
        public private(set) var failed = false
        /// The newest height reported while hidden, applied once at the paint: a page still building itself reports
        /// passing heights, and none of them may move its row.
        public private(set) var heldHeight: CGFloat?

        public init() {
            // Explicit default initializer for public struct.
        }

        public mutating func resetForNewHTML(hasCachedHeight: Bool = false) {
            reloadGeneration = 0
            crashCount = 0
            hasFinishedNavigation = false
            hasMeasuredHeight = hasCachedHeight
            hasPainted = false
            isSlow = false
            failed = false
            heldHeight = nil
        }

        /// Takes a height reported while hidden. Reveals the visual once navigation has also finished committing.
        public mutating func holdHeight(_ height: CGFloat) {
            heldHeight = height
            hasMeasuredHeight = true
            hasPainted = hasFinishedNavigation
        }

        /// A height reported at another width or text size is no longer this row's.
        public mutating func dropHeldHeight(hasCachedHeight: Bool = false) {
            heldHeight = nil
            hasMeasuredHeight = hasCachedHeight
        }

        /// Records that WebKit finished navigation and GPU tile commit. Reveals the visual once a height is known.
        public mutating func markFinishedNavigation() {
            hasFinishedNavigation = true
            if hasMeasuredHeight {
                hasPainted = true
            }
        }

        public mutating func markPainted() {
            hasFinishedNavigation = true
            hasMeasuredHeight = true
            hasPainted = true
        }

        public mutating func markFailed() {
            failed = true
        }

        /// iOS may Jetsam a backgrounded WebContent process: reload once with a new generation (restarting the
        /// watchdog), and fall back to plain text on a second termination.
        public mutating func handleTermination() {
            crashCount += 1
            if crashCount <= 1 {
                hasFinishedNavigation = false
                hasMeasuredHeight = false
                hasPainted = false
                heldHeight = nil
                reloadGeneration += 1
            } else {
                failed = true
            }
        }

        /// Watchdog fired for `generation`: a slow visual shows its fallback words and a late paint still replaces them;
        /// the last watchdog gives up, so a hung page stops running.
        public mutating func handleTimeout(for generation: Int, givesUp: Bool = false) {
            if !hasPainted, generation == reloadGeneration {
                isSlow = true
                failed = failed || givesUp
            }
        }
    }

    /// Lays one visual out in an offscreen `WKWebView`, with the on-screen renderer's document and lockdown, and returns
    /// its settled height, so a row can take its real height before it is ever drawn.
    @preconcurrency @MainActor
    public final class RichVisualMeasurement: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private static let settledHeightScript = """
            const root = document.getElementById("life-visual-root");
            root.getBoundingClientRect();
            await document.fonts.ready;
            return Math.ceil(root.getBoundingClientRect().height);
            """
        private var continuation: CheckedContinuation<CGFloat?, Never>?

        /// Nil when WebKit fails or takes longer than `timeout`: a visual's own script can hang.
        public static func height(
            document: String, width: CGFloat, viewportHeight: CGFloat, ruleList: WKContentRuleList,
            timeout: Duration = .seconds(6)
        ) async -> CGFloat? {
            let run = RichVisualMeasurement()
            let webView = WKWebView(
                frame: CGRect(x: 0, y: 0, width: width, height: viewportHeight),
                configuration: RichVisualWebKit.makeConfiguration(
                    contentRuleList: ruleList, heightHandler: run, linkHandler: run))
            webView.navigationDelegate = run
            let watchdog = Task {
                do { try await Task.sleep(for: timeout) } catch { return }
                run.finish(nil)
            }
            let height = await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    run.continuation = continuation
                    webView.loadHTMLString(document, baseURL: nil)
                }
            } onCancel: {
                Task { @MainActor in run.finish(nil) }
            }
            watchdog.cancel()
            webView.stopLoading()
            // The content controller holds its handlers strongly.
            webView.configuration.userContentController.removeAllScriptMessageHandlers()
            return height
        }

        private func finish(_ height: CGFloat?) {
            continuation?.resume(returning: height)
            continuation = nil
        }

        public func webView(_ webView: WKWebView, didFinish _: WKNavigation?) {
            Task {
                do {
                    let body = try await webView.callAsyncJavaScript(
                        Self.settledHeightScript, arguments: [:], in: nil, contentWorld: .defaultClient)
                    finish(body.flatMap(RichVisualWebKit.validatedHeight(from:)))
                } catch {
                    finish(nil)
                }
            }
        }

        public func webView(
            _: WKWebView, decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            await Task.yield()
            return RichVisualWebKit.decidePolicy(for: navigationAction)
        }

        public func webView(_: WKWebView, didFail _: WKNavigation?, withError _: any Error) { finish(nil) }

        public func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation?, withError _: any Error) {
            finish(nil)
        }

        public func webViewWebContentProcessDidTerminate(_: WKWebView) { finish(nil) }

        public func userContentController(_: WKUserContentController, didReceive _: WKScriptMessage) {
            // The bridge's early heights and links are ignored: only the settled height counts.
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    /// Persisted bounded LRU store of measured visual heights keyed by `(digest, widthBucket, dynamicType)`.
    /// Stores only truncated SHA-256 hashes and numeric heights in `Caches/` (never HTML or PII), enabling
    /// deterministic frame-1 heights across scroll recycling, app relaunches, and iPhone Duo posture changes.
    @preconcurrency @MainActor
    public final class RichVisualHeightStore {
        public struct Entry: Codable, Equatable, Sendable {
            public let key: String
            public let digest: String
            public let height: Double

            public init(key: String, digest: String, height: Double) {
                (self.key, self.digest, self.height) = (key, digest, height)
            }
        }

        public static let shared = RichVisualHeightStore()
        public static let defaultCapacity = 300

        private let fileURL: URL?
        private let capacity: Int
        private var entries: [Entry] = []
        private var indexByKey: [String: Int] = [:]
        private var saveTask: Task<Void, Never>?
        public private(set) var lastKnownWidth: CGFloat = 350

        public init(fileURL: URL? = RichVisualHeightStore.defaultFileURL(), capacity: Int = defaultCapacity) {
            self.fileURL = fileURL
            self.capacity = max(capacity, 1)
            loadFromDisk()
        }

        public static func defaultFileURL() -> URL? {
            FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
                .appendingPathComponent("visual-resting-heights.json")
        }

        public static func widthBucket(for width: CGFloat) -> Int {
            Int((max(width, 1) / 16).rounded()) * 16
        }

        public static func key(digest: String, width: CGFloat, dynamicTypeName: String) -> String {
            "\(digest):\(widthBucket(for: width)):\(dynamicTypeName)"
        }

        public func recordWidth(_ width: CGFloat) {
            guard width.isFinite, width > 0 else { return }
            lastKnownWidth = width
        }

        /// Exact height for `(digest, widthBucket, dynamicType)` only; returns `nil` for a different posture/type.
        public func exactHeight(for key: String) -> CGFloat? {
            guard let idx = indexByKey[key], entries.indices.contains(idx) else { return nil }
            return CGFloat(entries[idx].height)
        }

        /// Exact-key height first, falling back to the most recent bounded-LRU height for `digest` if none exists yet.
        public func height(for key: String, digest: String) -> CGFloat? {
            if let exact = exactHeight(for: key) {
                return exact
            }
            return entries.last(where: { $0.digest == digest }).map { CGFloat($0.height) }
        }

        public var count: Int { entries.count }

        public func store(_ height: CGFloat, for key: String, digest: String) {
            guard height.isFinite, height > 0 else { return }
            let clamped = Double(min(max(height, RichVisualWebKit.minHeight), RichVisualWebKit.maxHeight))
            if let existing = indexByKey[key], entries.indices.contains(existing) {
                entries.remove(at: existing)
            }
            entries.append(Entry(key: key, digest: digest, height: clamped))
            if entries.count > capacity {
                entries.removeFirst(entries.count - capacity)
            }
            rebuildIndex()
            scheduleSave()
        }

        /// Immediately flushes pending entries to disk atomically (used by tests and lifecycle hooks).
        public func flush() {
            saveTask?.cancel()
            saveTask = nil
            writeSnapshotToDisk(entries)
        }

        private func rebuildIndex() {
            indexByKey.removeAll(keepingCapacity: true)
            for (idx, entry) in entries.enumerated() {
                indexByKey[entry.key] = idx
            }
        }

        private func loadFromDisk() {
            guard let fileURL else { return }
            do {
                let data = try Data(contentsOf: fileURL)
                let decoded = try JSONDecoder().decode([Entry].self, from: data)
                let valid = decoded.filter {
                    !$0.key.isEmpty && !$0.digest.isEmpty && $0.height.isFinite && $0.height > 0
                }
                entries = Array(valid.suffix(capacity))
                rebuildIndex()
            } catch {
                entries = []
                indexByKey = [:]
            }
        }

        private func scheduleSave() {
            guard fileURL != nil else { return }
            saveTask?.cancel()
            let snapshot = entries
            saveTask = Task { [weak self] in
                do {
                    try await Task.sleep(for: .milliseconds(500))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                self?.writeSnapshotToDisk(snapshot)
            }
        }

        private func writeSnapshotToDisk(_ snapshot: [Entry]) {
            guard let fileURL else { return }
            do {
                let data = try JSONEncoder().encode(snapshot)
                try FileManager.default.createDirectory(
                    at: fileURL.deletingLastPathComponent(),
                    withIntermediateDirectories: true
                )
                try data.write(to: fileURL, options: [.atomic])
            } catch {
                // Persistence is an optimization; failures leave the in-memory cache intact.
            }
        }
    }
#endif
