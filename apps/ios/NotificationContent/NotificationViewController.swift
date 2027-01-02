import LifeNotifications
import LifeWire
import LifeUI
import SwiftUI
import UIKit
import UserNotifications
import UserNotificationsUI

/// A card's expanded notification: renders any request richly (`NotificationCardView` — drafts as their full platform
/// chat strip, plans, payments/QR codes, events, links, and questions) with zero duplicated default text
/// (`UNNotificationExtensionDefaultContentHidden = true`), and sets up to 4 smart per-card action buttons
/// (`OwnerRequestNotification.actions`). It reads nothing from Life: the request came with the notification, and a
/// draft-ready notification (a chat-draft card) is drawn from the title and body the service wrote, and Life's answer
/// to his ask from the words the service kept (`ThreadNotification.answerKey`). Links and a
/// draft's chat header open in their app (`UNNotificationExtensionUserInteractionEnabled`). Every answer is given by
/// the app (`IncidentNotifier`).
final class NotificationViewController: UIViewController, UNNotificationContentExtension {
    private let card = UIHostingController<AnyView?>(rootView: nil)
    /// The notification he is reading. iOS calls `didReceive` again when another of its thread arrives while it is open:
    /// that one never takes its place, or his Send would answer a card that isn't the one on screen.
    private var shown: UNNotificationRequest?
    private var lastMeasuredWidth: CGFloat = 0
    private var currentLife: String?
    private var currentClient: String?
    private var currentRequest: RequestForOwner?
    /// Of the screen's height. iOS shows no more than this above the buttons, and a taller view opens cut at its top;
    /// under it the card scrolls from its top.
    private static let maxExpandedShare: CGFloat = 0.42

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
        let incomingLife = content.userInfo[OwnerRequestNotification.lifeKey] as? String
        let incomingClient = content.userInfo[OwnerRequestNotification.pairingKey] as? String

        // Live append for incoming chat messages only when the same chat & pairing are already shown.
        if let chatPayload = ChatMessageNotification.payload(in: content.userInfo) {
            if let existing = shown {
                let existingPayload = ChatMessageNotification.payload(in: existing.content.userInfo)
                guard existingPayload?.pushId == chatPayload.pushId,
                    currentLife == incomingLife, currentClient == incomingClient
                else { return }
            }
            shown = notification.request
            currentLife = incomingLife
            currentClient = incomingClient
            currentRequest = nil
            var actions: [UNNotificationAction] = []
            if chatPayload.canSend { actions.append(ChatMessageNotification.replyAction) }
            if !chatPayload.isAlreadyRead { actions.append(ChatMessageNotification.markReadAction) }
            actions.append(ChatMessageNotification.muteAction)
            extensionContext?.notificationActions = actions
            var pictures: [String: CGImage] = [:]
            if let id = chatPayload.chatPicture?.oneID,
                let image = UIImage(contentsOfFile: Party.Picture.file(id, in: AppGroup.pictures).path)?.cgImage
            {
                pictures[id] = image
            }
            let view = NotificationChatMessageView(
                payload: chatPayload,
                openLife: { [weak self] in self?.extensionContext?.performNotificationDefaultAction() },
                measured: { [weak self] in self?.updatePreferredHeight() }
            )
            .environment(\.facePictures, pictures)
            card.rootView = AnyView(view)
            lastMeasuredWidth = 0
            updatePreferredHeight()
            return
        }

        guard shown == nil else { return }
        shown = notification.request
        currentLife = incomingLife
        currentClient = incomingClient
        let ownerRequest = OwnerRequestNotification.card(in: content.userInfo)
        currentRequest = ownerRequest
        // A draft-ready notification keeps no card: Send, Edit… and Later, its words its title and body.
        let draftReady = DraftReadyNotification.kept(in: content.userInfo)
        // With none of these, the category's own actions stay.
        let actions =
            OwnerRequestNotification.expandedActions(userInfo: content.userInfo)
            ?? ThreadNotification.expandedActions(userInfo: content.userInfo)
            ?? (content.categoryIdentifier == ThreadNotification.endedCategory
                ? ThreadNotification.endedActions(openTitle: GlanceCopy.openLife) : nil)
        if let actions {
            extensionContext?.notificationActions = actions
        }
        let view = NotificationCardView(
            requestForOwner: ownerRequest,
            isDraftReady: draftReady != nil,
            answer: content.userInfo[ThreadNotification.answerKey] as? String,
            hasAnswerButtons: ThreadNotification.expandedActions(userInfo: content.userInfo) != nil,
            fallbackTitle: content.title,
            fallbackSubtitle: content.subtitle,
            fallbackBody: content.body,
            openLife: { [weak self] in self?.extensionContext?.performNotificationDefaultAction() },
            measured: { [weak self] in self?.updatePreferredHeight() }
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
        // No window yet on the first measure: `measured` comes again once there is one.
        let screen = view.window?.windowScene?.screen.bounds.height ?? 874
        preferredContentSize = CGSize(width: width, height: min(measured.height, screen * Self.maxExpandedShare))
    }

    /// Opens a chat, web, or internal `life-open:` link (decoded via `URL.lifeRef` and converted to
    /// `life://open?ref=…&life=…`) in its app; when an internal link lacks an origin or the system refuses from the
    /// extension, opens the card in Life by its default action instead.
    private func openLink(_ url: URL) {
        let target: URL
        if let ref = URL.lifeRef(url) {
            guard
                let deep = OwnerRequestNotification.deepLink(
                    ref: ref, life: currentLife, client: currentClient, kind: currentRequest?.linkKind(for: ref))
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

    /// The app answers only the card on screen. A tap iOS names for another opens Life instead: nothing is answered.
    func didReceive(
        _ response: UNNotificationResponse,
        completionHandler completion: (UNNotificationContentExtensionResponseOption) -> Void
    ) {
        guard let shown else {
            completion(.doNotDismiss)
            extensionContext?.performNotificationDefaultAction()
            return
        }
        let incoming = response.notification.request
        let isSameChat: Bool = {
            guard let shownChat = ChatMessageNotification.payload(in: shown.content.userInfo),
                let incomingChat = ChatMessageNotification.payload(in: incoming.content.userInfo)
            else { return false }
            let incomingLife = incoming.content.userInfo[OwnerRequestNotification.lifeKey] as? String
            let incomingClient = incoming.content.userInfo[OwnerRequestNotification.pairingKey] as? String
            return shownChat.pushId == incomingChat.pushId
                && currentLife == incomingLife && currentClient == incomingClient
        }()
        guard isSameChat || OwnerRequestNotification.isSame(incoming, as: shown) else {
            completion(.doNotDismiss)
            extensionContext?.performNotificationDefaultAction()
            return
        }
        completion(.dismissAndForwardAction)
    }
}
