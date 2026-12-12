import LifeWire
import LifeUI
import SwiftUI
import UIKit
import UserNotifications
import UserNotificationsUI

/// A card's expanded notification: renders any decision richly (`NotificationCardView` — drafts as their full platform
/// chat strip, plans, payments/QR codes, events, paid runs, links, and questions) with zero duplicated default text
/// (`UNNotificationExtensionDefaultContentHidden = true`), and sets up to 4 smart per-card action buttons
/// (`OwnerRequestNotification.actions`). It reads nothing from Life: the decision came with the notification, and a
/// draft-ready notification (a chat-draft card, a quick suggestion) is drawn from the title and body the service wrote. Links and a
/// draft's chat header open in their app (`UNNotificationExtensionUserInteractionEnabled`). Every answer is given by
/// the app (`IncidentNotifier`).
final class NotificationViewController: UIViewController, UNNotificationContentExtension {
    /// The hosted card view: iOS calls `didReceive` again when another card of the same thread arrives while it is open.
    private let card = UIHostingController<AnyView?>(rootView: nil)
    private var lastMeasuredWidth: CGFloat = 0
    private var currentLife: String?
    private var currentClient: String?
    private var currentDecision: RequestForOwner?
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
        currentLife = content.userInfo[OwnerRequestNotification.lifeKey] as? String
        currentClient = content.userInfo[OwnerRequestNotification.pairingKey] as? String
        let decision = OwnerRequestNotification.card(in: content.userInfo)
        currentDecision = decision
        // A draft-ready notification keeps no card: Send, Edit… and (a card's) Later, its words its title and body.
        let draftReady = DraftReadyNotification.kept(in: content.userInfo)
        extensionContext?.notificationActions =
            draftReady.map { DraftReadyNotification.actions(isSuggestion: $0.suggestion != nil) }
            ?? decision.map(OwnerRequestNotification.actions) ?? []
        let view = NotificationCardView(
            decision: decision,
            isDraftReady: draftReady != nil,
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
                let deep = OwnerRequestNotification.deepLink(
                    ref: ref, life: currentLife, client: currentClient, kind: currentDecision?.linkKind(for: ref))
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
        _: UNNotificationResponse,
        completionHandler completion: (UNNotificationContentExtensionResponseOption) -> Void
    ) {
        completion(.dismissAndForwardAction)
    }
}
