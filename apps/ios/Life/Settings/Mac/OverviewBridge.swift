import Foundation
import LifeNavigation
import LifeSettingsMeta
import UIKit
import WebKit

/// Bridges `lifeHost` script messages and navigation policy from the Mac Settings overview `WKWebView`
/// to Life's native pages. Blocks every origin other than `life-overview://app`.
@MainActor
final class OverviewBridge: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    static let handlerName = "lifeHost"

    enum Destination: Equatable {
        case settings(SettingsPath)
        case computerBackup
        case finishAtComputer(FinishStep)
        case setupStep(id: String, isRepair: Bool)
    }

    var openDestination: @MainActor (Destination) -> Void
    var isSeen: Bool
    var hasLeadingButton: Bool
    var onOverlayStateChanged: (@MainActor (Bool) -> Void)?
    var onEscape: (@MainActor () -> Void)?

    init(
        isSeen: Bool,
        hasLeadingButton: Bool = false,
        openDestination: @escaping @MainActor (Destination) -> Void,
        onOverlayStateChanged: (@MainActor (Bool) -> Void)? = nil,
        onEscape: (@MainActor () -> Void)? = nil
    ) {
        self.isSeen = isSeen
        self.hasLeadingButton = hasLeadingButton
        self.openDestination = openDestination
        self.onOverlayStateChanged = onOverlayStateChanged
        self.onEscape = onEscape
    }

    static func destination(forShowSetup step: String) -> Destination {
        switch step {
        case "address": .setupStep(id: "reach", isRepair: false)
        case "messaging": .settings(.messagingNetworks)
        case "ai", "agents": .settings(.area(.aiUsage))
        case "backup": .computerBackup
        case "power": .finishAtComputer(.neverSleep)
        case "computer_screen": .finishAtComputer(.screen)
        default: .setupStep(id: step, isRepair: false)
        }
    }

    static func destination(forOpenSettingsNode node: String) -> Destination? {
        OverviewNodeSettings.path(for: node).map { .settings($0) }
    }

    func handleMessage(_ body: [String: Any]) {
        guard let kind = body["kind"] as? String else { return }
        switch kind {
        case "open_settings":
            guard let node = body["node"] as? String, !node.isEmpty,
                let destination = Self.destination(forOpenSettingsNode: node)
            else { return }
            openDestination(destination)
        case "sign_in":
            guard let network = body["network"] as? String, !network.isEmpty else { return }
            if network == "google" {
                openDestination(.setupStep(id: "google", isRepair: true))
            } else {
                let title = (body["title"] as? String) ?? network
                openDestination(.settings(.reconnectNetwork(source: network, label: title)))
            }
        case "older_chats":
            openDestination(.settings(.messagingNetworks))
        case "permission":
            guard let permission = body["permission"] as? String, !permission.isEmpty else { return }
            openDestination(.setupStep(id: "permission:\(permission)", isRepair: true))
        case "show_setup":
            guard let step = body["step"] as? String, !step.isEmpty else { return }
            openDestination(Self.destination(forShowSetup: step))
        case "pair_again":
            openDestination(.settings(.phone(.connection)))
        case "overlay_state":
            onOverlayStateChanged?((body["open"] as? Bool) == true)
        case "escape":
            onEscape?()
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

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation?) {
        onOverlayStateChanged?(false)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) {
        onOverlayStateChanged?(false)
        let seenFlag = isSeen ? "true" : "false"
        let leadingFlag = hasLeadingButton ? "true" : "false"
        webView.evaluateJavaScript(
            """
            window.dispatchEvent(new CustomEvent('life:seen', { detail: \(seenFlag) }));
            window.dispatchEvent(new CustomEvent('life:leading-button', { detail: \(leadingFlag) }));
            """,
            completionHandler: nil)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        onOverlayStateChanged?(false)
        guard let url = OverviewWebView.entryURL else { return }
        webView.load(URLRequest(url: url))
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
