import LifeConnector
import LocalAuthentication
import SwiftUI
import UIKit
import UserNotifications
import UserNotificationsUI

/// A card's expanded notification: renders any decision richly (`NotificationCardView` — drafts as their full platform
/// chat strip, plans, payments/QR codes, events, paid runs, links, and questions) with zero duplicated default text
/// (`UNNotificationExtensionDefaultContentHidden = true`), and sets up to 4 smart per-card action buttons
/// (`DecisionNotification.actions`). It reads nothing from Life: the decision came with the notification. Links and a
/// draft's chat header open in their app (`UNNotificationExtensionUserInteractionEnabled`). Send waits for Face ID or
/// passcode at that tap when enabled; every answer is then given by the app (`IncidentNotifier`).
final class NotificationViewController: UIViewController, UNNotificationContentExtension {
    /// The hosted card view: iOS calls `didReceive` again when another card of the same thread arrives while it is open.
    private let card = UIHostingController<AnyView?>(rootView: nil)
    private var lastMeasuredWidth: CGFloat = 0
    private var currentLife: String?
    private var currentClient: String?
    private var currentCheck: Decision?
    private static let maxExpandedHeight: CGFloat = 520

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(card)
        card.view.backgroundColor = .clear
        card.view.frame = view.bounds
        card.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(card.view)
        card.didMove(toParent: self)
        preferredContentSize = .zero
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if view.bounds.width > 0, abs(view.bounds.width - lastMeasuredWidth) > 1 {
            updatePreferredHeight()
        }
    }

    func didReceive(_ notification: UNNotification) {
        let content = notification.request.content
        currentLife =
            content.userInfo[DecisionNotification.lifeKey] as? String
            ?? content.userInfo["cardLife"] as? String
        currentClient =
            content.userInfo[DecisionNotification.pairingKey] as? String
            ?? content.userInfo["cardClient"] as? String
        let check = DecisionNotification.card(in: content.userInfo)
        currentCheck = check
        extensionContext?.notificationActions = check.map(DecisionNotification.actions) ?? []
        let view = NotificationCardView(
            check: check,
            fallbackTitle: content.title,
            fallbackSubtitle: content.subtitle,
            fallbackBody: content.body
        )
        .environment(
            \.openURL,
            OpenURLAction { [weak self] url in
                self?.openLink(url)
                return .handled
            })
        card.rootView = AnyView(view)
        lastMeasuredWidth = 0
        updatePreferredHeight()
    }

    private func updatePreferredHeight() {
        let width = view.bounds.width > 0 ? view.bounds.width : 340
        lastMeasuredWidth = width
        let measured = card.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        preferredContentSize = CGSize(width: width, height: min(measured.height, Self.maxExpandedHeight))
    }

    /// Opens a chat, web, or internal `life-open:` link (decoded via `URL.lifeRef` and converted to
    /// `life://open?ref=…&life=…`) in its app; when an internal link lacks an origin or the system refuses from the
    /// extension, opens the card in Life by its default action instead.
    private func openLink(_ url: URL) {
        let target: URL
        if let ref = URL.lifeRef(url) {
            guard
                let deep = DecisionNotification.deepLink(
                    ref: ref, life: currentLife, client: currentClient, kind: currentCheck?.linkKind(for: ref))
            else {
                extensionContext?.performNotificationDefaultAction()
                return
            }
            target = deep
        } else {
            target = url
        }
        extensionContext?.open(target) { [weak self] opened in
            if !opened { Task { @MainActor in self?.extensionContext?.performNotificationDefaultAction() } }
        }
    }

    func didReceive(
        _ response: UNNotificationResponse,
        completionHandler completion: @escaping (UNNotificationContentExtensionResponseOption) -> Void
    ) {
        Task {
            let proven = await DecisionNotification.isAnswerAllowed(response.actionIdentifier) {
                await AppGroup.asksFaceIDToSend ? Self.askOwner() : true
            }
            completion(proven ? .dismissAndForwardAction : .doNotDismiss)
        }
    }

    /// Face ID, or his passcode, every time it is asked.
    private static func askOwner() async -> Bool {
        (try? await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Send this message"))
            ?? false
    }
}
