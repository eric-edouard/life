#if canImport(WebKit)
    import Foundation
    import LifeWire
    import WebKit
    import os

    /// Private in-memory `WKURLSchemeHandler` serving only the verified inner artifact document at
    /// `life-preview://local/content`. Zero disk reads, zero network access and zero local servers.
    public final class ArtifactPreviewSchemeHandler: NSObject, WKURLSchemeHandler {
        private let documentData: Data

        public init(documentData: Data) {
            self.documentData = documentData
            super.init()
        }

        public func webView(_: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
            let method = (urlSchemeTask.request.httpMethod ?? "GET").uppercased()
            guard method == "GET",
                let url = urlSchemeTask.request.url,
                url.absoluteString == ArtifactPreviewScheme.contentURLString
            else {
                urlSchemeTask.didFailWithError(URLError(.unsupportedURL))
                return
            }
            let response = URLResponse(
                url: url,
                mimeType: "text/html",
                expectedContentLength: documentData.count,
                textEncodingName: "utf-8"
            )
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(documentData)
            urlSchemeTask.didFinish()
        }

        public func webView(_: WKWebView, stop _: any WKURLSchemeTask) {
            // Responses complete synchronously from in-memory bytes.
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    /// Shared WebKit configuration, rule compilation and navigation policy for isolated offline artifact previews
    /// (used by both the iOS app preview and macOS Kit regression tests).
    @preconcurrency @MainActor
    public enum ArtifactPreviewWebKit {
        /// Compiles the fail-closed content blocking rule list for artifact preview WebViews.
        public static func compileBlockingRules(
            identifier: String = ArtifactContentBlocking.identifier
        ) async -> WKContentRuleList? {
            guard let store = WKContentRuleListStore.default() else { return nil }
            do {
                return try await store.compileContentRuleList(
                    forIdentifier: identifier,
                    encodedContentRuleList: ArtifactContentBlocking.rulesJSON
                )
            } catch {
                Logger(subsystem: "com.ericedouard.life", category: "artifact-preview")
                    .error("Failed to compile artifact content rules: \(String(describing: type(of: error)))")
                return nil
            }
        }

        /// Builds a non-persistent `WKWebViewConfiguration` with the private in-memory scheme handler registered for
        /// `life-preview` and fail-closed network blocking rules installed. `allowsPageScripts` (an `html` draft) lets the
        /// page's own scripts run, with WebRTC removed first: it is the one way out content rules can't block.
        public static func makeConfiguration(
            documentData: Data,
            contentRuleList: WKContentRuleList,
            allowsPageScripts: Bool
        ) -> WKWebViewConfiguration {
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .nonPersistent()
            configuration.defaultWebpagePreferences.allowsContentJavaScript = false
            configuration.setURLSchemeHandler(
                ArtifactPreviewSchemeHandler(documentData: documentData),
                forURLScheme: ArtifactPreviewScheme.scheme
            )
            configuration.userContentController.add(contentRuleList)
            if allowsPageScripts {
                let userScript = WKUserScript(
                    source: RichVisualWebKit.webrtcLockdownScript,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: false,
                    in: .page
                )
                configuration.userContentController.addUserScript(userScript)
            }
            return configuration
        }

        /// Permits only `about:blank` in the main frame and `life-preview://local/content` in the sandboxed subframe, and
        /// page scripts in that subframe alone, when `allowsPageScripts`.
        public static func decidePolicy(
            for navigationAction: WKNavigationAction,
            preferences: WKWebpagePreferences,
            allowsPageScripts: Bool
        ) -> (WKNavigationActionPolicy, WKWebpagePreferences) {
            preferences.allowsContentJavaScript = false
            guard let targetFrame = navigationAction.targetFrame,
                let url = navigationAction.request.url,
                ArtifactNavigationPolicy.isAllowed(url, isMainFrame: targetFrame.isMainFrame)
            else {
                return (.cancel, preferences)
            }
            preferences.allowsContentJavaScript = allowsPageScripts && !targetFrame.isMainFrame
            return (.allow, preferences)
        }
    }
#endif
