@testable import LifeNavigation
import LifeWebPreview
import Foundation
import LifeWire
import Testing
#if canImport(AppKit) && canImport(WebKit)
    import AppKit
    import WebKit
#endif

@Test func attachmentKindClassifiesImagesVideosHTMLAndDocuments() {
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/photo.jpg")) == .image)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/shot.heic")) == .image)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/clip.mp4")) == .video)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/clip.mov")) == .video)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/page.html")) == .html)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/page.htm")) == .html)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/page.xhtml")) == .html)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/report.pdf")) == .document)
    #expect(AttachmentKind.classify(url: URL(fileURLWithPath: "/tmp/loop.gif")) == .document)

    for name in ["photo.jpg", "clip.mov", "loop.gif", "report.pdf"] {
        let url = URL(fileURLWithPath: "/tmp/" + name)
        #expect(AttachmentKind.classify(url: url, headerBytes: Data("<html>".utf8)) == .html)
    }
    // Unnamed files sniffed by leading bytes: HTML never falls through to Quick Look.
    let unnamed = URL(fileURLWithPath: "/tmp/Attachment")
    #expect(AttachmentKind.classify(url: unnamed, headerBytes: Data("  \n<!DOCTYPE html><html>".utf8)) == .html)
    let bomHTML = Data([0xEF, 0xBB, 0xBF]) + Data("<html><body>hi</body></html>".utf8)
    #expect(AttachmentKind.classify(url: unnamed, headerBytes: bomHTML) == .html)
    let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10]) + Data("JFIF".utf8)
    #expect(AttachmentKind.classify(url: unnamed, headerBytes: jpeg) == .image)
    #expect(AttachmentKind.classify(url: unnamed, headerBytes: Data("GIF89a".utf8)) == .document)
    let mp4 = Data([0, 0, 0, 0x18]) + Data("ftypisom".utf8)
    #expect(AttachmentKind.classify(url: unnamed, headerBytes: mp4) == .video)
    #expect(AttachmentKind.classify(url: unnamed, headerBytes: Data("%PDF-1.7".utf8)) == .document)
}

@Test func attachmentHTMLPreviewEnforcesSizeCeilingAndRegularFileChecks() throws {
    let dir = URL.temporaryDirectory.appending(path: "attachment-html-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

    let valid = dir.appending(path: "note.html")
    let payload = Data("<!doctype html><html><body><p>Hello</p></body></html>".utf8)
    try payload.write(to: valid)
    #expect(AttachmentHTMLPreview.read(at: valid, maxBytes: 1024) == .ready(payload))
    #expect(AttachmentHTMLPreview.read(at: valid, maxBytes: 10) == .tooLarge)

    let empty = dir.appending(path: "empty.html")
    try Data().write(to: empty)
    #expect(AttachmentHTMLPreview.read(at: empty) == .unreadable)
    #expect(AttachmentHTMLPreview.read(at: dir) == .unreadable)
    #expect(AttachmentHTMLPreview.read(at: dir.appending(path: "missing.html")) == .unreadable)
}

@Test func attachmentPagerClampsBoundsAndReportsPosition() {
    var empty = AttachmentPager(count: 0, initialIndex: 3)
    #expect(empty.count == 0 && empty.index == 0 && !empty.isPaged && empty.positionLabel == nil)
    empty.step(1)
    #expect(empty.index == 0)

    let single = AttachmentPager(count: 1, initialIndex: 5)
    #expect(single.index == 0 && !single.isPaged && single.positionLabel == nil)
    #expect(!single.canGoPrevious && !single.canGoNext)

    var gallery = AttachmentPager(count: 5, initialIndex: -2)
    #expect(gallery.index == 0 && gallery.isPaged && gallery.positionLabel == "1 of 5")
    #expect(!gallery.canGoPrevious && gallery.canGoNext)

    gallery.select(2)
    #expect(gallery.index == 2 && gallery.positionLabel == "3 of 5")
    #expect(gallery.canGoPrevious && gallery.canGoNext)

    gallery.step(10)
    #expect(gallery.index == 4 && gallery.positionLabel == "5 of 5")
    #expect(gallery.canGoPrevious && !gallery.canGoNext)
}

@MainActor @Test func pageTempFilesSniffsUnnamedHTMLAndCleansUpPagedItemsTogether() async throws {
    let root = URL.temporaryDirectory.appending(path: "page-temp-html-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let files = PageTempFiles(root: root)
    let page = UUID()

    let html = try await files.file("tok-html", named: "File", page: page) {
        Data("<!doctype html><html><body>Hi</body></html>".utf8)
    }
    #expect(html.lastPathComponent == "File.html")

    let photo1 = try await files.file("tok-1", named: "One.jpg", page: page) { Data([0xFF, 0xD8, 0xFF, 0xE0]) }
    let photo2 = try await files.file("tok-2", named: "Two.jpg", page: page) { Data([0xFF, 0xD8, 0xFF, 0xE0]) }
    #expect(FileManager.default.fileExists(atPath: html.path))
    #expect(FileManager.default.fileExists(atPath: photo1.path))
    #expect(FileManager.default.fileExists(atPath: photo2.path))

    files.drop(page)
    #expect(!FileManager.default.fileExists(atPath: html.path))
    #expect(!FileManager.default.fileExists(atPath: photo1.path))
    #expect(!FileManager.default.fileExists(atPath: photo2.path))
}

#if canImport(AppKit) && canImport(WebKit)
    @MainActor
    private final class HTMLAttachmentProbe: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var navigations: [(url: String, isMainFrame: Bool, allowed: Bool, jsAllowed: Bool)] = []
        private var continuation: CheckedContinuation<String, Never>?
        private var buffered: String?

        func waitForMessage(timeoutSeconds: Double = 5) async -> String {
            if let buffered {
                self.buffered = nil
                return buffered
            }
            return await withCheckedContinuation { continuation in
                self.continuation = continuation
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(timeoutSeconds))
                    guard let self, let pending = self.continuation else { return }
                    self.continuation = nil
                    pending.resume(returning: "")
                }
            }
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            let text = String(describing: message.body)
            if let pending = continuation {
                continuation = nil
                pending.resume(returning: text)
            } else {
                buffered = text
            }
        }

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            preferences: WKWebpagePreferences
        ) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
            await Task.yield()
            preferences.allowsContentJavaScript = true
            let (policy, updated) = ArtifactPreviewWebKit.decidePolicy(
                for: navigationAction, preferences: preferences, allowsPageScripts: false)
            navigations.append(
                (
                    url: navigationAction.request.url?.absoluteString ?? "",
                    isMainFrame: navigationAction.targetFrame?.isMainFrame ?? false,
                    allowed: policy == .allow,
                    jsAllowed: updated.allowsContentJavaScript
                ))
            return (policy, updated)
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    @Suite(.serialized)
    @MainActor
    internal struct AttachmentHTMLWebKitTests {
        @Test internal func htmlAttachmentRendersOfflineWithScriptsDisabledAndExternalLoadsBlocked() async throws {
            _ = NSApplication.shared
            let ruleID = "\(ArtifactContentBlocking.identifier).attachment.test"
            let rules = try #require(await ArtifactPreviewWebKit.compileBlockingRules(identifier: ruleID))
            let untrustedHTML = Data(
                """
                <!doctype html><html lang="en"><head><meta charset="utf-8"><title>Receipt</title></head>
                <body>
                  <h1 id="title">Hotel Receipt</h1>
                  <img id="ext" src="https://example.com/tracker.png">
                  <script>document.getElementById("title").textContent = "PWNED";</script>
                </body></html>
                """.utf8)
            let config = ArtifactPreviewWebKit.makeConfiguration(
                documentData: untrustedHTML,
                contentRuleList: rules,
                allowsPageScripts: false
            )
            let probe = HTMLAttachmentProbe()
            config.userContentController.add(probe, contentWorld: .defaultClient, name: "probe")
            let probeScript = """
                (() => {
                  const h1 = document.getElementById("title");
                  const img = document.getElementById("ext");
                  if (!h1 || !img) return;
                  const report = () => {
                    window.webkit.messageHandlers.probe.postMessage(
                      document.URL + "|" + h1.textContent + "|" + (img.naturalWidth === 0 ? "blocked" : "loaded")
                    );
                  };
                  if (img.complete) report();
                  else { img.addEventListener("error", report); img.addEventListener("load", report); setTimeout(report, 300); }
                })();
                """
            config.userContentController.addUserScript(
                WKUserScript(
                    source: probeScript, injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: .defaultClient)
            )
            let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 600), configuration: config)
            webView.navigationDelegate = probe
            let window = NSWindow(
                contentRect: webView.frame, styleMask: .borderless, backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = webView
            window.orderBack(nil)
            defer {
                webView.stopLoading()
                webView.navigationDelegate = nil
                config.userContentController.removeScriptMessageHandler(forName: "probe", contentWorld: .defaultClient)
                window.contentView = nil
                window.orderOut(nil)
                Task { @MainActor in
                    try? await WKContentRuleListStore.default()?.removeContentRuleList(forIdentifier: ruleID)
                }
            }

            webView.loadHTMLString(AttachmentHTMLPreview.outerHTML, baseURL: nil)
            let message = await probe.waitForMessage()
            #expect(message == "life-preview://local/content|Hotel Receipt|blocked")
            #expect(probe.navigations.allSatisfy { !$0.jsAllowed })
            #expect(
                probe.navigations.filter(\.allowed).allSatisfy {
                    ["about:blank", ArtifactPreviewScheme.contentURLString].contains($0.url)
                })
        }
    }
#endif
