import Foundation
import LifeWire

/// One foreground presentation decision per notification delivery:
/// - System foreground banners and lists are always suppressed (`willPresent` never returns `.banner` or `.list`).
/// - Visible destinations update inline with no toast.
/// - Other active pages show at most one transient `ToastHost` toast, deduplicated per event.
/// - Existing sound behavior is preserved (reminders still sound; Hey Life cues never double with system sound).
/// - Background delivery and notification actions stay untouched (iOS does not call `willPresent` in background).
/// - V10 privacy scope: mismatched pairings and hidden subjects are suppressed before any toast is posted.
public struct ForegroundNotificationRouter: Sendable {
    public struct Event: Sendable, Equatable {
        public var identifier: String
        public var title: String
        public var subtitle: String
        public var body: String
        public var route: NotificationRoute?
        public var kind: String?
        public var cardRef: String?
        public var cardVersion: String?
        public var reminderID: String?
        public var isLocalRing: Bool
        public var isHeyLifeLocal: Bool
        public var isMacReach: Bool
        public var isResultReplacement: Bool
        public var isDraftReady: Bool
        public var isPairingMismatched: Bool
        /// V10 privacy hook: hidden subjects never produce unprompted foreground toasts or sounds.
        public var isHiddenSubject: Bool

        public init(
            identifier: String,
            title: String,
            subtitle: String = "",
            body: String = "",
            route: NotificationRoute? = nil,
            kind: String? = nil,
            cardRef: String? = nil,
            cardVersion: String? = nil,
            reminderID: String? = nil,
            isLocalRing: Bool = false,
            isHeyLifeLocal: Bool = false,
            isMacReach: Bool = false,
            isResultReplacement: Bool = false,
            isDraftReady: Bool = false,
            isPairingMismatched: Bool = false,
            isHiddenSubject: Bool = false
        ) {
            self.identifier = identifier
            self.title = title
            self.subtitle = subtitle
            self.body = body
            self.route = route
            self.kind = kind
            self.cardRef = cardRef
            self.cardVersion = cardVersion
            self.reminderID = reminderID
            self.isLocalRing = isLocalRing
            self.isHeyLifeLocal = isHeyLifeLocal
            self.isMacReach = isMacReach
            self.isResultReplacement = isResultReplacement
            self.isDraftReady = isDraftReady
            self.isPairingMismatched = isPairingMismatched
            self.isHiddenSubject = isHiddenSubject
        }
    }

    public struct Context: Sendable, Equatable {
        public var isOnMainThread: Bool
        public var isChatDestinationVisible: Bool
        public var isCardDestinationVisible: Bool
        public var isPendantVisible: Bool
        public var isHostUpdatesVisible: Bool
        public var isSpokenListeningToastShown: Bool
        public var didShowInlineRing: Bool

        public init(
            isOnMainThread: Bool = false,
            isChatDestinationVisible: Bool = false,
            isCardDestinationVisible: Bool = false,
            isPendantVisible: Bool = false,
            isHostUpdatesVisible: Bool = false,
            isSpokenListeningToastShown: Bool = false,
            didShowInlineRing: Bool = false
        ) {
            self.isOnMainThread = isOnMainThread
            self.isChatDestinationVisible = isChatDestinationVisible
            self.isCardDestinationVisible = isCardDestinationVisible
            self.isPendantVisible = isPendantVisible
            self.isHostUpdatesVisible = isHostUpdatesVisible
            self.isSpokenListeningToastShown = isSpokenListeningToastShown
            self.didShowInlineRing = didShowInlineRing
        }
    }

    public enum ToastKind: Sendable, Equatable {
        case chatMessage, draftReady, card, reminder, heyLife, appointment, exactAlert, pendant, hostUpdate, other
    }

    public struct ToastSpec: Sendable, Equatable {
        public let subjectKey: String
        public let kind: ToastKind
        public let title: String
        public let detail: String?
        public let route: NotificationRoute?

        public init(subjectKey: String, kind: ToastKind, title: String, detail: String?, route: NotificationRoute?) {
            self.subjectKey = subjectKey
            self.kind = kind
            self.title = title
            self.detail = detail
            self.route = route
        }
    }

    public struct Decision: Sendable, Equatable {
        public let shouldPlaySystemSound: Bool
        public let toast: ToastSpec?
        public let isDuplicate: Bool

        public static let silent = Self(shouldPlaySystemSound: false, toast: nil, isDuplicate: false)
        public static let duplicate = Self(shouldPlaySystemSound: false, toast: nil, isDuplicate: true)
    }

    public var dedupeWindow: TimeInterval
    private var seen: [String: Date] = [:]
    private static let maxSeen = 64

    public init(dedupeWindow: TimeInterval = 60) {
        self.dedupeWindow = dedupeWindow
    }

    public mutating func reset() { seen.removeAll() }

    public mutating func decide(_ event: Event, context: Context, now: Date) -> Decision {
        prune(now: now)
        guard !event.isResultReplacement, !event.isPairingMismatched, !event.isHiddenSubject,
            !event.isMacReach, !event.isHeyLifeLocal
        else { return .silent }

        if let reminderID = event.reminderID {
            let key = "reminder:\(reminderID)"
            guard markIfNew(key, now: now) else { return .duplicate }
            let isVisibleInline =
                event.isLocalRing ? (context.isOnMainThread && context.didShowInlineRing) : context.isOnMainThread
            let toast = isVisibleInline ? nil : makeToast(event, subjectKey: key, kind: .reminder)
            // Preserve existing sound behavior: a reminder still sounds in case he is not looking.
            return Decision(shouldPlaySystemSound: true, toast: toast, isDuplicate: false)
        }

        switch event.route {
        case .thread(let pushId, _, _, _):
            let keyPart = pushId ?? event.identifier
            let dedupeKey = "thread:\(keyPart):\(event.kind ?? "thread")"
            guard markIfNew(dedupeKey, now: now) else { return .duplicate }
            let isAlreadyShown =
                context.isOnMainThread || (event.kind == "thread.heard" && context.isSpokenListeningToastShown)
            let toast = isAlreadyShown ? nil : makeToast(event, subjectKey: "thread:\(keyPart)", kind: .heyLife)
            return Decision(shouldPlaySystemSound: false, toast: toast, isDuplicate: false)

        case .requestForOwner(let pushId, _, _, _, _):
            let dedupeKey = "card:\(pushId):\(event.cardVersion ?? "")"
            guard markIfNew(dedupeKey, now: now) else { return .duplicate }
            let isVisibleInline = context.isChatDestinationVisible || context.isCardDestinationVisible
            let kind: ToastKind = event.isDraftReady ? .draftReady : .card
            let toast =
                isVisibleInline ? nil : makeToast(event, subjectKey: "card:\(event.cardRef ?? pushId)", kind: kind)
            return Decision(shouldPlaySystemSound: false, toast: toast, isDuplicate: false)

        case .pendant:
            let dedupeKey = "pendant:\(event.identifier):\(event.title):\(event.body)"
            guard markIfNew(dedupeKey, now: now) else { return .duplicate }
            let toast =
                context.isPendantVisible
                ? nil : makeToast(event, subjectKey: "pendant:\(event.identifier)", kind: .pendant)
            return Decision(shouldPlaySystemSound: false, toast: toast, isDuplicate: false)

        case .hostUpdate:
            let dedupeKey = "hostUpdate:\(event.title)"
            guard markIfNew(dedupeKey, now: now) else { return .duplicate }
            let toast =
                (context.isHostUpdatesVisible || context.isOnMainThread)
                ? nil : makeToast(event, subjectKey: "hostUpdate", kind: .hostUpdate)
            return Decision(shouldPlaySystemSound: false, toast: toast, isDuplicate: false)

        case .hostMove:
            let dedupeKey = "hostMove:\(event.title)"
            guard markIfNew(dedupeKey, now: now) else { return .duplicate }
            return Decision(
                shouldPlaySystemSound: false, toast: makeToast(event, subjectKey: "hostMove", kind: .hostUpdate),
                isDuplicate: false)

        case .appointment(let pushId, _, _, _):
            let key = "appointment:\(pushId)"
            guard markIfNew(key, now: now) else { return .duplicate }
            return Decision(
                shouldPlaySystemSound: false, toast: makeToast(event, subjectKey: key, kind: .appointment),
                isDuplicate: false)

        case .exactAlert(let pushId, _, _):
            let key = "exactAlert:\(pushId)"
            guard markIfNew(key, now: now) else { return .duplicate }
            return Decision(
                shouldPlaySystemSound: false, toast: makeToast(event, subjectKey: key, kind: .exactAlert),
                isDuplicate: false)

        case .chatMessage(let pushId, let chatRef, _, _):
            let dedupeKey = "chat:\(pushId):\(event.cardVersion ?? event.body)"
            guard markIfNew(dedupeKey, now: now) else { return .duplicate }
            if context.isChatDestinationVisible {
                return .silent
            }
            return Decision(
                shouldPlaySystemSound: false,
                toast: makeToast(event, subjectKey: "chat:\(chatRef ?? pushId)", kind: .chatMessage),
                isDuplicate: false)

        case .chatMessagesRemoved, .removed:
            return .silent

        case nil:
            let dedupeKey = "other:\(event.identifier):\(event.title):\(event.body)"
            guard markIfNew(dedupeKey, now: now) else { return .duplicate }
            return Decision(
                shouldPlaySystemSound: false,
                toast: makeToast(event, subjectKey: "other:\(event.identifier)", kind: .other), isDuplicate: false)
        }
    }

    private mutating func prune(now: Date) {
        let cutoff = now.addingTimeInterval(-dedupeWindow)
        seen = seen.filter { $0.value >= cutoff }
    }

    private mutating func markIfNew(_ key: String, now: Date) -> Bool {
        if let previous = seen[key], now.timeIntervalSince(previous) < dedupeWindow { return false }
        if seen.count >= Self.maxSeen, let oldest = seen.min(by: { $0.value < $1.value })?.key {
            seen.removeValue(forKey: oldest)
        }
        seen[key] = now
        return true
    }

    private func makeToast(_ event: Event, subjectKey: String, kind: ToastKind) -> ToastSpec? {
        let trimmedTitle = event.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let firstBodyLine = event.body
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty })
        let title = trimmedTitle.isEmpty ? (kind == .draftReady ? "Draft ready" : firstBodyLine ?? "") : trimmedTitle
        guard !title.isEmpty else { return nil }
        let trimmedSubtitle = event.subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let detail: String? =
            if !trimmedSubtitle.isEmpty, trimmedSubtitle != title {
                trimmedSubtitle
            } else if kind != .draftReady, !trimmedTitle.isEmpty, let firstBodyLine, firstBodyLine != title {
                firstBodyLine
            } else {
                nil
            }
        return ToastSpec(subjectKey: subjectKey, kind: kind, title: title, detail: detail, route: event.route)
    }
}
