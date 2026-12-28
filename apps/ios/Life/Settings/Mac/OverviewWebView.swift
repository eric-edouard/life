import LifeTransport
import SwiftUI
import UIKit
import WebKit

/// Hosts the original shared computer overview page (`overview-page.html?in=app`) inside Mac Settings.
/// Fills its pane and scrolls internally, scales down via `pageZoom` below 864 px so the animated 3-column
/// map never collapses into the page's narrow list breakpoint (`max-width: 860px`), and pauses polling via `life:seen`.
struct OverviewWebView: UIViewRepresentable {
    let colorScheme: ColorScheme
    let isSeen: Bool
    let hasLeadingButton: Bool
    let closeOverlayTrigger: Int
    let pageZoom: CGFloat
    let pairingGeneration: Int?
    let send: OverviewSchemeHandler.RequestSender
    let openDestination: @MainActor (OverviewBridge.Destination) -> Void
    let onOverlayStateChanged: @MainActor (Bool) -> Void
    let onEscape: @MainActor () -> Void

    static let entryURL = URL(
        string: "\(OverviewSchemeHandler.scheme)://\(OverviewSchemeHandler.host)/overview?in=app")

    func makeCoordinator() -> Coordinator {
        Coordinator(
            isSeen: isSeen, hasLeadingButton: hasLeadingButton, send: send, openDestination: openDestination,
            onOverlayStateChanged: onOverlayStateChanged, onEscape: onEscape)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(context.coordinator.schemeHandler, forURLScheme: OverviewSchemeHandler.scheme)
        config.userContentController.add(context.coordinator.bridge, name: OverviewBridge.handlerName)

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator.bridge
        webView.uiDelegate = context.coordinator.bridge
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.bounces = false
        webView.scrollView.isScrollEnabled = true
        // MacShell ignores the top title-bar safe area; disable automatic scroll-view insets so the page's own
        // 40px top padding aligns the headline with the 44pt floating-column button.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        webView.pageZoom = pageZoom

        context.coordinator.webView = webView
        context.coordinator.lastGeneration = pairingGeneration
        context.coordinator.lastSeen = isSeen
        context.coordinator.lastLeadingButton = hasLeadingButton
        context.coordinator.lastCloseOverlayTrigger = closeOverlayTrigger
        if let url = Self.entryURL {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.bridge.openDestination = openDestination
        context.coordinator.bridge.isSeen = isSeen
        context.coordinator.bridge.hasLeadingButton = hasLeadingButton
        context.coordinator.bridge.onOverlayStateChanged = onOverlayStateChanged
        context.coordinator.bridge.onEscape = onEscape

        let style: UIUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        if webView.overrideUserInterfaceStyle != style {
            webView.overrideUserInterfaceStyle = style
        }
        if abs(webView.pageZoom - pageZoom) > 0.005 {
            webView.pageZoom = pageZoom
        }
        if context.coordinator.lastGeneration != pairingGeneration {
            context.coordinator.lastGeneration = pairingGeneration
            onOverlayStateChanged(false)
            if let url = Self.entryURL {
                webView.load(URLRequest(url: url))
            }
        }
        if context.coordinator.lastSeen != isSeen {
            context.coordinator.lastSeen = isSeen
            let flag = isSeen ? "true" : "false"
            webView.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('life:seen', { detail: \(flag) }));",
                completionHandler: nil)
        }
        if context.coordinator.lastLeadingButton != hasLeadingButton {
            context.coordinator.lastLeadingButton = hasLeadingButton
            let flag = hasLeadingButton ? "true" : "false"
            webView.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('life:leading-button', { detail: \(flag) }));",
                completionHandler: nil)
        }
        if context.coordinator.lastCloseOverlayTrigger != closeOverlayTrigger {
            context.coordinator.lastCloseOverlayTrigger = closeOverlayTrigger
            webView.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('life:close-overlay'));",
                completionHandler: nil)
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.schemeHandler.cancelAll()
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: OverviewBridge.handlerName)
        coordinator.webView = nil
    }

    @MainActor
    final class Coordinator {
        let schemeHandler: OverviewSchemeHandler
        let bridge: OverviewBridge
        weak var webView: WKWebView?
        var lastGeneration: Int?
        var lastSeen: Bool?
        var lastLeadingButton: Bool?
        var lastCloseOverlayTrigger: Int = 0

        init(
            isSeen: Bool,
            hasLeadingButton: Bool,
            send: @escaping OverviewSchemeHandler.RequestSender,
            openDestination: @escaping @MainActor (OverviewBridge.Destination) -> Void,
            onOverlayStateChanged: @escaping @MainActor (Bool) -> Void,
            onEscape: @escaping @MainActor () -> Void
        ) {
            self.schemeHandler = OverviewSchemeHandler(send: send)
            self.bridge = OverviewBridge(
                isSeen: isSeen, hasLeadingButton: hasLeadingButton, openDestination: openDestination,
                onOverlayStateChanged: onOverlayStateChanged, onEscape: onEscape)
        }
    }
}
