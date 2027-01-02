import Foundation
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import Observation
import SwiftUI
import UIKit
import WebKit

/// Hosts a handed-over checkout turn inside `OutsideThread.browserTurn`: starts in the clean in-app `WKWebView`
/// (Tier 2) when `presentation.startsInApp` is true, and flips cleanly in-place to `BrowserTurnPage` (Tier 3) inside
/// the same full-screen cover when the owner taps "Open on computer instead" or handoff fails.
struct CheckoutTurnHost: View {
    let presentation: BrowserTurnPresentation
    let paired: PairedLife?
    let savedCards: BrowserTurnSavedCards
    let handoff: @MainActor (PairedLife) async throws -> BrowserTurn.Handoff
    let send: @MainActor (BrowserTurn.LookRequest, PairedLife) async throws -> BrowserTurn.Answer
    let stream: BrowserTurnPage.Stream
    let sendCard: @MainActor (BrowserTurn.CardWrite, PairedLife) async -> BrowserTurn.CardFillOutcome
    let answerRequest: BrowserTurnPage.Answer
    let close: () -> Void

    @State private var useComputer: Bool

    init(
        presentation: BrowserTurnPresentation,
        paired: PairedLife?,
        savedCards: BrowserTurnSavedCards,
        handoff: @escaping @MainActor (PairedLife) async throws -> BrowserTurn.Handoff,
        send: @escaping @MainActor (BrowserTurn.LookRequest, PairedLife) async throws -> BrowserTurn.Answer,
        stream: @escaping BrowserTurnPage.Stream,
        sendCard: @escaping @MainActor (BrowserTurn.CardWrite, PairedLife) async -> BrowserTurn.CardFillOutcome,
        answerRequest: @escaping BrowserTurnPage.Answer,
        close: @escaping () -> Void
    ) {
        self.presentation = presentation
        self.paired = paired
        self.savedCards = savedCards
        self.handoff = handoff
        self.send = send
        self.stream = stream
        self.sendCard = sendCard
        self.answerRequest = answerRequest
        self.close = close
        _useComputer = State(initialValue: !presentation.startsInApp)
    }

    var body: some View {
        if useComputer {
            BrowserTurnPage(
                presentation: presentation,
                paired: paired,
                savedCards: savedCards,
                send: send,
                stream: stream,
                sendCard: sendCard,
                answerRequest: answerRequest,
                close: close
            )
        } else {
            CheckoutWebViewPage(
                presentation: presentation,
                paired: paired,
                handoff: handoff,
                answerRequest: answerRequest,
                openOnComputer: { useComputer = true },
                close: close
            )
        }
    }
}

/// Tier 2 clean in-app checkout (`WKWebView` with a non-persistent data store, zero user scripts, zero message
/// handlers, and zero JavaScript evaluation). Seeds sanitized guest cookies from `POST /browser-turn/handoff` before
/// loading the public `https:` checkout URL, supports GET and POST 3DS popups, and keeps instant fallback to the still-
/// held computer browser. Leaving without answering keeps the computer browser open.
struct CheckoutWebViewPage: View {
    private struct ReadyHandoff: Equatable, Sendable {
        let url: URL
        let host: String
        let cookies: [BrowserTurn.Cookie]
    }

    private static let sideWidth: CGFloat = 200
    private static let lowest: CGFloat = 700

    let presentation: BrowserTurnPresentation
    @State private var paired: PairedLife?
    let handoff: @MainActor (PairedLife) async throws -> BrowserTurn.Handoff
    let answerRequest: BrowserTurnPage.Answer
    let openOnComputer: () -> Void
    let close: () -> Void

    init(
        presentation: BrowserTurnPresentation,
        paired: PairedLife?,
        handoff: @escaping @MainActor (PairedLife) async throws -> BrowserTurn.Handoff,
        answerRequest: @escaping BrowserTurnPage.Answer,
        openOnComputer: @escaping () -> Void,
        close: @escaping () -> Void
    ) {
        self.presentation = presentation
        _paired = State(initialValue: paired)
        self.handoff = handoff
        self.answerRequest = answerRequest
        self.openOnComputer = openOnComputer
        self.close = close
    }

    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var ready: ReadyHandoff?
    @State private var controller = CheckoutWebController()
    @State private var isAnswering = false
    @State private var failure: String?
    @State private var outcome: ComputerScreenOutcome.Words?
    @State private var closeGate = ComputerScreenCloseGate()

    private var isCovered: Bool { scenePhase != .active }
    private var showsRailControls: Bool { outcome == nil && !isCovered }
    private var displayedHost: String { controller.activeHost ?? ready?.host ?? presentation.site }
    private var isReadyForPage: Bool { ready != nil && controller.hasStartedLoad }

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            if let outcome {
                ComputerScreenOutcome(words: outcome, moveOn: moveOn)
            } else {
                page.transition(.opacity.animation(Motion.leave))
            }
            if isCovered { Palette.bg.ignoresSafeArea().accessibilityHidden(true) }
        }
        .motion(Motion.leave, value: outcome)
        .task { await loadHandoff() }
        .onDisappear { controller.tearDown() }
        .toolbar(hasTrailingSideBar && showsRailControls ? .visible : .hidden, for: .navigationBar)
        .toolbar {
            if hasTrailingSideBar, showsRailControls {
                if controller.canNavigateBack {
                    RailBackItem(label: "Back", accessibilityID: AID.browserTurnBack, action: { controller.goBack() })
                }
                CloseItem(accessibilityID: AID.browserTurnClose, close: close)
            }
        }
        .ensuringNavigationStack()
    }

    // MARK: Layout

    private var page: some View {
        GeometryReader { room in
            let isSide = room.size.width >= Metrics.duoSplitMinWidth && room.size.height < Self.lowest
            let layout = isSide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
            VStack(spacing: 0) {
                top
                layout {
                    webStage.frame(maxWidth: .infinity, maxHeight: .infinity)
                    controls(isSide: isSide).frame(width: isSide ? Self.sideWidth : nil)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var top: some View {
        let canGoBack = controller.canNavigateBack
        let stacksSafari = dynamicTypeSize.isAccessibilitySize
        return VStack(spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.s) {
                if !hasTrailingSideBar {
                    InlineBackButton(
                        label: "Back",
                        markSize: Metrics.CompactTab.icon,
                        action: { controller.goBack() }
                    )
                    .opacity(canGoBack ? 1 : 0)
                    .disabled(!canGoBack)
                    .accessibilityHidden(!canGoBack)
                    .accessibilityIdentifier(AID.browserTurnBack)
                    .stands(as: "checkout.back")
                }
                address.frame(maxWidth: .infinity)
                if !stacksSafari {
                    openInSafariButton
                }
                if !hasTrailingSideBar {
                    ComputerScreenKey(label: GlanceCopy.close, action: close) {
                        Glyph(.close, size: Metrics.CompactTab.icon)
                    }
                    .accessibilityIdentifier(AID.browserTurnClose)
                    .stands(as: "checkout.close")
                }
            }
            if stacksSafari {
                openInSafariButton
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.s)
        .motion(Motion.standard, value: canGoBack)
        .motion(Motion.standard, value: controller.hasPopup)
    }

    private var address: some View {
        let site = displayedHost
        return VStack(spacing: 0) {
            HStack(spacing: Metrics.Spacing.xs) {
                if !site.isEmpty { Glyph(.lock, size: 12).foregroundStyle(Palette.muted) }
                Text(site)
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(2)
                    .truncationMode(.head)
                    .multilineTextAlignment(.center)
            }
            if controller.hasPopup {
                Text("New window").font(.meta).foregroundStyle(Palette.muted)
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.xs)
        .frame(minHeight: Metrics.tapTarget)
        .barGlass(in: .rect(cornerRadius: Metrics.tapTarget / 2))
        .stands(as: "checkout.address")
        .opacity(site.isEmpty ? 0 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(controller.hasPopup ? "\(site), new window" : site)
        .accessibilityHidden(site.isEmpty)
        .accessibilityIdentifier(AID.browserTurnSite)
    }

    private var openInSafariButton: some View {
        Button(action: openInSafari) {
            Text("Open in Safari")
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
                .padding(.horizontal, Metrics.Spacing.s)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(controller.hasPopup || (controller.currentURL == nil && ready == nil))
        .opacity(controller.hasPopup ? 0 : 1)
        .accessibilityHidden(controller.hasPopup)
        .accessibilityIdentifier(AID.checkoutOpenInSafari)
    }

    private var webStage: some View {
        ZStack(alignment: .bottom) {
            if let ready {
                CheckoutWebViewSurface(
                    controller: controller,
                    url: ready.url,
                    cookies: ready.cookies,
                    onInitialLoadFailed: openOnComputer
                )
                .accessibilityIdentifier(AID.checkoutWebView)
            }
            if !controller.hasCommitted {
                VStack(spacing: Metrics.Spacing.m) {
                    Spinner().foregroundStyle(Palette.fg)
                    Text("Opening checkout").font(.line).foregroundStyle(Palette.muted)
                }
                .fadesIn(after: PageLoading.wait)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Palette.bg)
                .accessibilityElement(children: .combine)
                .transition(.opacity)
            }
            if let failure {
                Text(failure)
                    .font(.line)
                    .foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Metrics.Spacing.m)
                    .padding(.vertical, Metrics.Spacing.s)
                    .frame(minHeight: Metrics.tapTarget)
                    .background(Palette.sheet, in: .rect(cornerRadius: Metrics.Radius.pill))
                    .padding(.horizontal, Metrics.Spacing.s)
                    .padding(.bottom, Metrics.Spacing.s)
                    .accessibilityIdentifier(AID.browserTurnFailure)
                    .transition(.opacity)
            }
        }
        .clipped()
        .motion(Motion.standard, value: controller.hasCommitted)
        .motion(Motion.standard, value: failure)
    }

    private func controls(isSide: Bool) -> some View {
        let isStacked = isSide || dynamicTypeSize.isAccessibilitySize
        let layout =
            isStacked
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        return layout {
            Group {
                if controller.hasPopup {
                    Button("Close popup") { controller.closePopup() }
                        .buttonStyle(.pill(.quiet, size: .row))
                        .accessibilityIdentifier(AID.checkoutClosePopup)
                } else {
                    Button("Open on computer instead", action: openOnComputer)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                        .contentShape(.rect)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(AID.checkoutOpenOnComputer)
                }
            }
            .stands(as: "checkout.fallback")
            if let done = presentation.done {
                Button(done.label, action: answer)
                    .buttonStyle(.pill(.quiet, size: .row, isBusy: isAnswering))
                    .disabled(controller.hasPopup || !isReadyForPage)
                    .opacity(controller.hasPopup ? 0 : 1)
                    .accessibilityHidden(controller.hasPopup)
                    .accessibilityIdentifier(AID.browserTurnAnswer)
                    .stands(as: "checkout.answer")
            }
        }
        .padding(Metrics.Spacing.m)
        .motion(Motion.standard, value: controller.hasPopup)
        .motion(Motion.standard, value: isReadyForPage)
    }

    // MARK: Actions

    private func loadHandoff() async {
        guard ready == nil else { return }
        guard let paired else {
            openOnComputer()
            return
        }
        do {
            let result = try await handoff(paired)
            guard !Task.isCancelled else { return }
            guard let url = BrowserTurn.CheckoutPolicy.publicHTTPSURL(result.url) else {
                openOnComputer()
                return
            }
            let host = url.host() ?? result.host
            controller.prepare(initialURL: url, initialHost: host)
            ready = ReadyHandoff(url: url, host: host, cookies: result.cookies)
        } catch {
            guard !Task.isCancelled else { return }
            openOnComputer()
        }
    }

    private func openInSafari() {
        guard let target = controller.currentURL ?? ready?.url,
            BrowserTurn.CheckoutPolicy.publicHTTPSURL(target) != nil
        else { return }
        Task {
            _ = await UIApplication.shared.open(target)
        }
    }

    private func answer() {
        guard !isAnswering, !controller.hasPopup, let done = presentation.done,
            let request = presentation.card.answer(done)
        else { return }
        (isAnswering, failure) = (true, nil)
        Task {
            let state = await answerRequest(request, paired) { state in
                if ThreadRequests.settles(by: request, as: state), outcome == nil {
                    outcome = .init(title: presentation.doneTitle, line: "The browser is closed.")
                }
            }
            isAnswering = false
            guard outcome == nil else { return }
            failure =
                if case .failed(let why, _) = state { why.line(sends: false) } else { "Your answer didn’t go through." }
        }
    }

    private func moveOn() {
        guard closeGate.take() else { return }
        door.dismissCard(presentation.cardRef, in: cards)
        close()
    }
}

/// Owns the clean non-persistent `WKWebView`, optional child 3DS popup `WKWebView`, cookie seeding, and public-`https:`
/// navigation enforcement. Contains zero user scripts, zero script message handlers, and zero JavaScript evaluation.
@MainActor @Observable private final class CheckoutWebController {
    private final class Delegate: NSObject, WKNavigationDelegate, WKUIDelegate {
        private weak var owner: CheckoutWebController?

        init(owner: CheckoutWebController) {
            self.owner = owner
            super.init()
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            await Task.yield()
            return owner?.decidePolicy(for: webView, navigationAction: navigationAction) ?? .cancel
        }

        func webView(_ webView: WKWebView, didCommit _: WKNavigation?) {
            owner?.didNavigate(in: webView)
        }

        func webView(_ webView: WKWebView, didFinish _: WKNavigation?) {
            owner?.didNavigate(in: webView)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation _: WKNavigation?, withError error: any Error) {
            owner?.didFailInitialLoad(in: webView, error: error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            owner?.didTerminate(webView)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            owner?.createPopup(from: webView, configuration: configuration, navigationAction: navigationAction)
        }

        func webViewDidClose(_ webView: WKWebView) {
            owner?.didClose(webView)
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    private static let webKitFrameLoadInterrupted = 102

    private(set) var currentURL: URL?
    private(set) var currentHost: String?
    private(set) var canGoBack = false
    private(set) var hasPopup = false
    private(set) var popupHost: String?
    private(set) var popupCanGoBack = false
    private(set) var hasStartedLoad = false
    private(set) var hasCommitted = false

    @ObservationIgnored private weak var container: UIView?
    @ObservationIgnored private var bridge: Delegate?
    @ObservationIgnored private var webView: WKWebView?
    @ObservationIgnored private var popupWebView: WKWebView?
    @ObservationIgnored private var urlWatch: NSKeyValueObservation?
    @ObservationIgnored private var backWatch: NSKeyValueObservation?
    @ObservationIgnored private var popupURLWatch: NSKeyValueObservation?
    @ObservationIgnored private var popupBackWatch: NSKeyValueObservation?
    @ObservationIgnored private var seedTask: Task<Void, Never>?
    @ObservationIgnored private var onInitialLoadFailed: (() -> Void)?
    @ObservationIgnored private var initialLoadPolicyBlocked = false
    @ObservationIgnored private var isTornDown = false

    var activeHost: String? {
        if hasPopup { return popupHost ?? currentHost }
        return currentHost
    }

    var canNavigateBack: Bool { hasPopup ? popupCanGoBack : canGoBack }

    func prepare(initialURL: URL, initialHost: String) {
        currentURL = initialURL
        currentHost = initialHost
    }

    func attach(
        to container: UIView, url: URL, cookies: [BrowserTurn.Cookie], onInitialLoadFailed: @escaping () -> Void
    ) {
        guard webView == nil else { return }
        isTornDown = false
        initialLoadPolicyBlocked = false
        self.container = container
        self.onInitialLoadFailed = onInitialLoadFailed

        let webBridge = Delegate(owner: self)
        bridge = webBridge

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true

        let primary = WKWebView(frame: .zero, configuration: configuration)
        primary.navigationDelegate = webBridge
        primary.uiDelegate = webBridge
        primary.allowsBackForwardNavigationGestures = true
        primary.scrollView.keyboardDismissMode = .interactive
        pin(primary, inside: container)
        webView = primary

        urlWatch = primary.observe(\.url) { [weak self] _, _ in
            Task { @MainActor [weak self] in self?.syncPrimaryState() }
        }
        backWatch = primary.observe(\.canGoBack) { [weak self] _, _ in
            Task { @MainActor [weak self] in self?.syncPrimaryState() }
        }

        seedTask = Task { @MainActor [weak self] in
            guard let self, let primary = self.webView else { return }
            let cookieStore = primary.configuration.websiteDataStore.httpCookieStore
            let httpCookies = BrowserTurn.CheckoutPolicy.httpCookies(for: cookies)
            for cookie in httpCookies {
                guard !Task.isCancelled, !self.isTornDown else { return }
                await cookieStore.setCookie(cookie)
            }
            guard !Task.isCancelled, !self.isTornDown, let primary = self.webView else { return }
            self.hasStartedLoad = true
            primary.load(URLRequest(url: url))
        }
    }

    func goBack() {
        if hasPopup {
            popupWebView?.goBack()
        } else {
            webView?.goBack()
        }
    }

    func closePopup() {
        popupURLWatch = nil
        popupBackWatch = nil
        if let child = popupWebView {
            child.stopLoading()
            child.navigationDelegate = nil
            child.uiDelegate = nil
            child.removeFromSuperview()
            popupWebView = nil
        }
        hasPopup = false
        popupHost = nil
        popupCanGoBack = false
        syncPrimaryState()
    }

    func tearDown() {
        isTornDown = true
        seedTask?.cancel()
        seedTask = nil
        closePopup()
        urlWatch = nil
        backWatch = nil
        if let primary = webView {
            primary.stopLoading()
            primary.navigationDelegate = nil
            primary.uiDelegate = nil
            primary.removeFromSuperview()
            webView = nil
        }
        bridge = nil
        container = nil
        onInitialLoadFailed = nil
    }

    // MARK: Delegate callbacks

    private func decidePolicy(for webView: WKWebView, navigationAction: WKNavigationAction) -> WKNavigationActionPolicy
    {
        guard let url = navigationAction.request.url else {
            if webView === self.webView, !hasCommitted { initialLoadPolicyBlocked = true }
            return .cancel
        }
        let isMainFrame = navigationAction.targetFrame?.isMainFrame != false
        if isMainFrame {
            if webView === popupWebView, url.absoluteString == "about:blank" {
                return .allow
            }
            guard BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) != nil else {
                if webView === self.webView, !hasCommitted { initialLoadPolicyBlocked = true }
                return .cancel
            }
            return .allow
        }
        let raw = url.absoluteString
        if raw == "about:blank" || raw == "about:srcdoc" {
            return .allow
        }
        return BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) != nil ? .allow : .cancel
    }

    private func didNavigate(in webView: WKWebView) {
        if webView === self.webView {
            hasCommitted = true
            initialLoadPolicyBlocked = false
            syncPrimaryState()
        } else if webView === popupWebView {
            syncPopupState()
        }
    }

    private func didFailInitialLoad(in webView: WKWebView, error: any Error) {
        guard webView === self.webView, !hasCommitted, !isTornDown else { return }
        if initialLoadPolicyBlocked {
            onInitialLoadFailed?()
            return
        }
        let code = (error as NSError).code
        guard code != NSURLErrorCancelled, code != Self.webKitFrameLoadInterrupted else { return }
        onInitialLoadFailed?()
    }

    private func didTerminate(_ webView: WKWebView) {
        guard !isTornDown else { return }
        if webView === popupWebView {
            closePopup()
        } else if webView === self.webView {
            onInitialLoadFailed?()
        }
    }

    private func createPopup(
        from webView: WKWebView,
        configuration: WKWebViewConfiguration,
        navigationAction: WKNavigationAction
    ) -> WKWebView? {
        let request = navigationAction.request
        let method = request.httpMethod?.uppercased() ?? "GET"
        if method == "GET", let url = request.url, url.absoluteString != "about:blank" {
            if BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) != nil {
                webView.load(request)
            }
            return nil
        }
        if let url = request.url, url.absoluteString != "about:blank",
            BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) == nil
        {
            return nil
        }
        return openPopup(configuration: configuration)
    }

    private func didClose(_ webView: WKWebView) {
        if webView === popupWebView {
            closePopup()
        }
    }

    // MARK: Private helpers

    private func openPopup(configuration: WKWebViewConfiguration) -> WKWebView? {
        guard !isTornDown, let container, let bridge else { return nil }
        closePopup()
        let child = WKWebView(frame: .zero, configuration: configuration)
        child.navigationDelegate = bridge
        child.uiDelegate = bridge
        child.scrollView.keyboardDismissMode = .interactive
        pin(child, inside: container)
        popupWebView = child
        hasPopup = true
        popupURLWatch = child.observe(\.url) { [weak self] _, _ in
            Task { @MainActor [weak self] in self?.syncPopupState() }
        }
        popupBackWatch = child.observe(\.canGoBack) { [weak self] _, _ in
            Task { @MainActor [weak self] in self?.syncPopupState() }
        }
        return child
    }

    private func syncPrimaryState() {
        guard let webView else { return }
        canGoBack = webView.canGoBack
        if let url = webView.url, BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) != nil {
            currentURL = url
            if let host = url.host(), !host.isEmpty {
                currentHost = host
            }
        }
    }

    private func syncPopupState() {
        guard let popupWebView else { return }
        popupCanGoBack = popupWebView.canGoBack
        if let url = popupWebView.url, BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) != nil {
            popupHost = url.host()
        }
    }

    private func pin(_ child: UIView, inside parent: UIView) {
        child.translatesAutoresizingMaskIntoConstraints = false
        parent.addSubview(child)
        NSLayoutConstraint.activate([
            child.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
            child.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
            child.topAnchor.constraint(equalTo: parent.topAnchor),
            child.bottomAnchor.constraint(equalTo: parent.bottomAnchor),
        ])
    }

    deinit {
        // Explicit deinitializer for SwiftLint `required_deinit`.
    }
}

private struct CheckoutWebViewSurface: UIViewRepresentable {
    let controller: CheckoutWebController
    let url: URL
    let cookies: [BrowserTurn.Cookie]
    let onInitialLoadFailed: () -> Void

    static func dismantleUIView(_: UIView, coordinator: CheckoutWebController) {
        coordinator.tearDown()
    }

    func makeCoordinator() -> CheckoutWebController { controller }

    func makeUIView(context _: Context) -> UIView {
        let container = UIView(frame: .zero)
        container.backgroundColor = .clear
        controller.attach(to: container, url: url, cookies: cookies, onInitialLoadFailed: onInitialLoadFailed)
        return container
    }

    func updateUIView(_: UIView, context _: Context) {
        // Initial handoff URL and cookies are loaded once per presentation.
    }
}
