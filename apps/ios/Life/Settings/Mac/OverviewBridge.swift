import Foundation
import LifeNavigation
import UIKit
import WebKit

/// Bridges `lifeHost` script messages and navigation policy from the Mac Settings overview `WKWebView`
/// to Life's native pages and layout state. Blocks every origin other than `life-overview://app`.
@MainActor
final class OverviewBridge: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    static let handlerName = "lifeHost"

    enum Surface: String, Equatable {
        case other
        case activity
        case settings

        var isFullPane: Bool { self != .other }
    }

    var onSurface: @MainActor (Surface) -> Void
    var onHeight: @MainActor (CGFloat) -> Void
    var onDialogOpen: @MainActor () -> Void
    var openDestination: @MainActor (Destination) -> Void

    enum Destination: Equatable {
        case reconnectNetwork(network: String, label: String)
        case messagingNetworks
        case aiUsage
        case computerBackup
        case finishAtComputer(FinishStep)
        case setupStep(id: String, isRepair: Bool)
    }

    init(
        onSurface: @escaping @MainActor (Surface) -> Void,
        onHeight: @escaping @MainActor (CGFloat) -> Void,
        onDialogOpen: @escaping @MainActor () -> Void,
        openDestination: @escaping @MainActor (Destination) -> Void
    ) {
        self.onSurface = onSurface
        self.onHeight = onHeight
        self.onDialogOpen = onDialogOpen
        self.openDestination = openDestination
    }

    static func destination(forShowSetup step: String) -> Destination {
        switch step {
        case "messaging": .messagingNetworks
        case "ai": .aiUsage
        case "backup": .computerBackup
        case "power": .finishAtComputer(.neverSleep)
        case "computer_screen": .finishAtComputer(.screen)
        default: .setupStep(id: step, isRepair: false)
        }
    }

    func handleMessage(_ body: [String: Any]) {
        guard let kind = body["kind"] as? String else { return }
        switch kind {
        case "surface":
            if let raw = body["surface"] as? String, let surface = Surface(rawValue: raw) {
                onSurface(surface)
            }
        case "height":
            if let raw = body["height"] as? Double, raw > 0 {
                onHeight(CGFloat(raw))
            }
        case "dialog":
            if body["open"] as? Bool == true {
                onDialogOpen()
            }
        case "sign_in":
            guard let network = body["network"] as? String, !network.isEmpty else { return }
            if network == "google" {
                openDestination(.setupStep(id: "google", isRepair: true))
            } else {
                let title = (body["title"] as? String) ?? network
                openDestination(.reconnectNetwork(network: network, label: title))
            }
        case "older_chats":
            openDestination(.messagingNetworks)
        case "permission":
            guard let permission = body["permission"] as? String, !permission.isEmpty else { return }
            openDestination(.setupStep(id: "permission:\(permission)", isRepair: true))
        case "show_setup":
            guard let step = body["step"] as? String, !step.isEmpty else { return }
            openDestination(Self.destination(forShowSetup: step))
        default:
            break
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
            Self.isOwnOrigin(message.frameInfo.request.url),
            let body = message.body as? [String: Any]
        else { return }
        handleMessage(body)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        let url = navigationAction.request.url
        if Self.isOwnOrigin(url) {
            decisionHandler(.allow)
            return
        }
        if let url, Self.isExternalWeb(url) {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url, Self.isExternalWeb(url) {
            UIApplication.shared.open(url)
        }
        return nil
    }

    private static func isOwnOrigin(_ url: URL?) -> Bool {
        url?.scheme == OverviewSchemeHandler.scheme && url?.host == OverviewSchemeHandler.host
    }

    private static func isExternalWeb(_ url: URL) -> Bool {
        let scheme = url.scheme?.lowercased()
        return scheme == "https" || scheme == "http"
    }
}
