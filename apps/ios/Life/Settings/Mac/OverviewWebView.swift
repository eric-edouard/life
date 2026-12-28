import LifeTransport
import SwiftUI
import UIKit
import WebKit

/// Hosts the original shared computer overview page (`overview-page.html?in=app`) inside Mac Settings.
/// Scales down via `pageZoom` below the page's 860 px breakpoint so the animated 3-column map never collapses,
/// enables internal scrolling on Activity and Settings surfaces, and pauses polling via `life:seen`.
struct OverviewWebView: UIViewRepresentable {
    let colorScheme: ColorScheme
    let isFullPane: Bool
    let isSeen: Bool
    let pageZoom: CGFloat
    let pairingGeneration: Int?
    let send: OverviewSchemeHandler.RequestSender
    let onSurface: @MainActor (OverviewBridge.Surface) -> Void
    let onHeight: @MainActor (CGFloat) -> Void
    let onDialogOpen: @MainActor () -> Void
    let openDestination: @MainActor (OverviewBridge.Destination) -> Void

    static let entryURL = URL(string: "\(OverviewSchemeHandler.scheme)://\(OverviewSchemeHandler.host)/overview?in=app")

    func makeCoordinator() -> Coordinator {
        Coordinator(
            send: send,
            onSurface: onSurface,
            onHeight: onHeight,
            onDialogOpen: onDialogOpen,
            openDestination: openDestination)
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
        webView.scrollView.isScrollEnabled = isFullPane
        webView.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        webView.pageZoom = pageZoom

        context.coordinator.webView = webView
        context.coordinator.lastGeneration = pairingGeneration
        context.coordinator.lastSeen = isSeen
        if let url = Self.entryURL {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.bridge.onSurface = onSurface
        context.coordinator.bridge.onHeight = onHeight
        context.coordinator.bridge.onDialogOpen = onDialogOpen
        context.coordinator.bridge.openDestination = openDestination

        let style: UIUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        if webView.overrideUserInterfaceStyle != style {
            webView.overrideUserInterfaceStyle = style
        }
        if abs(webView.pageZoom - pageZoom) > 0.005 {
            webView.pageZoom = pageZoom
        }
        if webView.scrollView.isScrollEnabled != isFullPane {
            webView.scrollView.isScrollEnabled = isFullPane
            if !isFullPane {
                webView.scrollView.setContentOffset(.zero, animated: false)
            }
        }
        if context.coordinator.lastGeneration != pairingGeneration {
            context.coordinator.lastGeneration = pairingGeneration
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

        init(
            send: @escaping OverviewSchemeHandler.RequestSender,
            onSurface: @escaping @MainActor (OverviewBridge.Surface) -> Void,
            onHeight: @escaping @MainActor (CGFloat) -> Void,
            onDialogOpen: @escaping @MainActor () -> Void,
            openDestination: @escaping @MainActor (OverviewBridge.Destination) -> Void
        ) {
            self.schemeHandler = OverviewSchemeHandler(send: send)
            self.bridge = OverviewBridge(
                onSurface: onSurface,
                onHeight: onHeight,
                onDialogOpen: onDialogOpen,
                openDestination: openDestination)
        }
    }
}
