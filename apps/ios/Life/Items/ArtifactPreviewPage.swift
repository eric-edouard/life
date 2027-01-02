import LifeNavigation
import LifeWebPreview
import LifeUI
import LifeWire
import SwiftUI
import WebKit

/// One private artifact revision opened from a `life:artifact:<id>/<rev>` link in Ask Life.
struct ArtifactPresentation: Identifiable {
    let id = UUID()
    let ref: ArtifactRef
    let title: String?
}

/// Isolated offline preview of a private artifact revision fetched over the authenticated paired channel.
/// Independently verifies the snapshot digest in `LifeTransport`, extracts and digest-checks the host's escaped
/// `srcdoc` into an in-memory `life-preview://local/content` scheme handler (leaving the verified snapshot intact),
/// and installs a fail-closed `WKContentRuleList` blocking all network loads. An `html` draft runs its own scripts inside
/// the sandboxed frame; a `markdown` one runs none.
struct ArtifactPreviewPage: View {
    private struct ReadyPreview {
        let payload: ArtifactPreviewPayload
        let prepared: PreparedArtifactPreview
        let ruleList: WKContentRuleList
    }

    let presentation: ArtifactPresentation
    @Environment(LifeStore.self) private var life
    /// `nil` while fetching or compiling rules; `.some(nil)` when unavailable, tampered or rule compilation fails.
    @State private var loaded: ReadyPreview??
    @State private var reloadAttempt = 0

    var body: some View {
        ZStack {
            switch loaded {
            case .none:
                PageLoading()
            case .some(.none):
                VStack(spacing: Metrics.Spacing.m) {
                    Text("Life couldn’t open this private preview.")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                    Button(PhoneCopy.tryAgain) { reloadAttempt += 1 }
                        .buttonStyle(.pill(.quiet, size: .compact))
                        .fixedSize()
                }
                .padding(Metrics.Spacing.m)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .some(.some(let ready)):
                ArtifactSandboxedWebView(
                    prepared: ready.prepared,
                    contentRuleList: ready.ruleList,
                    allowsPageScripts:
                        ready.payload.manifest.format == "html" && ready.prepared.sandboxAllowsScripts
                )
                .id(ready.payload.verifiedDigest)
                .transition(Motion.replaces)
            }
        }
        .motion(Motion.standard, value: loaded == nil)
        .attachmentHeader(navigationTitle)
        .onChange(of: life.isOutOfReach) { wasOut, isOut in
            if wasOut, !isOut, case .some(.none) = loaded {
                reloadAttempt += 1
            }
        }
        .task(id: "\(presentation.id):\(reloadAttempt)") {
            loaded = nil
            async let fetched = life.artifactPreview(presentation.ref)
            async let compiledRules = ArtifactPreviewWebKit.compileBlockingRules()
            guard let payload = await fetched,
                let ruleList = await compiledRules,
                let prepared = ArtifactPreviewSecurity.prepare(payload)
            else {
                loaded = .some(nil)
                return
            }
            loaded = .some(ReadyPreview(payload: payload, prepared: prepared, ruleList: ruleList))
        }
    }

    private var navigationTitle: String {
        if case .some(.some(let ready)) = loaded { return ready.payload.manifest.title }
        return presentation.title ?? "Preview"
    }
}

/// Opaque, non-persistent `WKWebView` with pre-installed network-blocking `WKContentRuleList`, in-memory private
/// `life-preview://local/content` scheme handler, page scripts in the sandboxed frame only, zero popups, zero native JS
/// bridges and strict main-frame blank / subframe content navigation denial.
private struct ArtifactSandboxedWebView: UIViewRepresentable {
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let allowsPageScripts: Bool
        var loadedHTML: String?

        init(allowsPageScripts: Bool) {
            self.allowsPageScripts = allowsPageScripts
            super.init()
        }

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            preferences: WKWebpagePreferences
        ) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
            await Task.yield()
            return ArtifactPreviewWebKit.decidePolicy(
                for: navigationAction, preferences: preferences, allowsPageScripts: allowsPageScripts)
        }

        func webView(
            _: WKWebView,
            createWebViewWith _: WKWebViewConfiguration,
            for _: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            nil
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    let prepared: PreparedArtifactPreview
    let contentRuleList: WKContentRuleList
    let allowsPageScripts: Bool

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.loadedHTML = nil
        uiView.stopLoading()
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
        uiView.configuration.userContentController.removeAllContentRuleLists()
        uiView.configuration.userContentController.removeAllUserScripts()
    }

    func makeCoordinator() -> Coordinator { Coordinator(allowsPageScripts: allowsPageScripts) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = ArtifactPreviewWebKit.makeConfiguration(
            documentData: prepared.documentData,
            contentRuleList: contentRuleList,
            allowsPageScripts: allowsPageScripts
        )
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.topEdgeEffect.style = .soft
        view.scrollView.bottomEdgeEffect.style = .soft
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        guard context.coordinator.loadedHTML != prepared.outerHTML else { return }
        context.coordinator.loadedHTML = prepared.outerHTML
        uiView.loadHTMLString(prepared.outerHTML, baseURL: nil)
    }
}
