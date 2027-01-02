import LifeNavigation
import LifeWire

/// Signing in to one messaging app from this phone: what to show and to say at each point of it (pure).
public struct NetworkSignInStage: Equatable, Sendable {
    /// What the one button does.
    public enum Act: Equatable, Sendable {
        case close, copyCode, lookAgain, openApp, openUpdates, start, submit
    }

    /// How far the app is from Life: the line drawn between them.
    public enum Link: Equatable, Sendable { case apart, joining, joined }

    /// What he fills in or uses, between the words and the steps.
    public enum Content: Equatable, Sendable {
        case code(String)
        case form(BridgeSignInStep)
        case qrCode(String)
    }

    public let title: String
    public let lead: String
    public let link: Link
    public let lines: [FinishLine]
    public let content: Content?
    /// Nil: there is nothing to tap, Life waits.
    public let button: String?
    public let act: Act
    public let isBusy: Bool
    /// The network's other way in (`phone` or `qr`), offered beside this one.
    public let otherFlow: String?

    /// Whether the button asks something of the computer, so it waits while the computer is out of reach.
    public var asksComputer: Bool { act != .close && act != .openUpdates }

    private init(
        title: String, lead: String, link: Link, lines: [FinishLine], content: Content? = nil, button: String?,
        act: Act, isBusy: Bool = false, otherFlow: String? = nil
    ) {
        (self.title, self.lead, self.link, self.lines) = (title, lead, link, lines)
        (self.content, self.button, self.act, self.isBusy) = (content, button, act, isBusy)
        self.otherFlow = otherFlow
    }

    /// Where `phase` of `source`'s sign-in stands.
    /// - Parameters:
    ///   - hasBegun: he did his part of the first step (`NetworkReconnectStore.hasBegun`).
    ///   - isFirstNetwork: the computer has none of what messaging needs yet, so it is installed on the way.
    public init(
        _ source: String, label: String, phase: BridgeSignInPhase?, hasBegun: Bool = false,
        isFirstNetwork: Bool = false
    ) {
        let takesCode = source == "whatsapp"
        let steps =
            takesCode
            ? ["Get a code here", "Type it in \(label)", "Messages come in by themselves"]
            : ["Sign in to \(label) here", "Life connects it by itself", "Messages come in"]
        func lines(_ marks: FinishLine.Mark...) -> [FinishLine] { zip(steps, marks).map { FinishLine($0, $1) } }
        let gain = "Life can then read your \(label) chats, and send what you approve."
        let start = takesCode ? "Get a code" : "Sign in"

        guard let phase else {
            self.init(
                title: "Sign in to \(label)", lead: gain, link: .apart, lines: lines(.now, .next, .next),
                button: start, act: .start)
            return
        }

        switch phase {
        case .starting:
            self.init(
                title: "Sign in to \(label)",
                lead: isFirstNetwork
                    ? "Your computer installs what messaging needs first. It can take a few minutes." : gain,
                link: .joining, lines: lines(.now, .next, .next), button: "Connecting", act: .start, isBusy: true)
        case .step(let step):
            // Said before he types it, not after.
            let kept = source == "line" && step.fields.contains(where: \.isSecret) ? Self.linePassword : nil
            let words = step.instructions.flatMap { $0.isEmpty ? nil : $0 } ?? gain
            self.init(
                title: "Sign in to \(label)", lead: [words, kept].compactMap(\.self).joined(separator: " "),
                link: .apart, lines: lines(.now, .next, .next), content: .form(step),
                button: takesCode ? start : "Continue", act: .submit, otherFlow: step.fallbackFlow)
        case .sending(let step):
            self.init(
                title: "Signing in to \(label)", lead: Self.sendingLead(source, label: label), link: .joining,
                // Only a code flow's form is still step one: a password, or the network's own page, is already behind him.
                lines: takesCode && step.type != .cookies ? lines(.now, .next, .next) : lines(.done, .now, .next),
                button: "Connecting",
                act: .submit, isBusy: true)
        case .waiting(let step):
            self.init(waiting: step, source, label: label, lines: lines(.done, .now, .next))
        case .failed(let why):
            self.init(
                title: "\(label) didn’t connect", lead: why, link: .apart,
                lines: hasBegun ? lines(.done, .stopped, .next) : lines(.stopped, .next, .next),
                button: "Try again", act: .start)
        case .needsUpdate(let why):
            self.init(
                title: "\(label) didn’t connect", lead: why, link: .apart,
                lines: hasBegun ? lines(.done, .stopped, .next) : lines(.stopped, .next, .next),
                button: "Open Updates", act: .openUpdates)
        case .done:
            self.init(
                title: "\(label) is connected", lead: "New messages come in from now on.", link: .joined, lines: [],
                button: "Done", act: .close)
        }
    }

    private init(waiting step: BridgeSignInStep, _ source: String, label: String, lines: [FinishLine]) {
        let data = step.display?.data.flatMap { $0.isEmpty ? nil : $0 }
        let words = NetworkReconnectWords.instructions(for: step, of: source) ?? ""
        switch (step.display?.type, data) {
        case (.qrCode, let data?):
            // Telegram's QR payload (`tg://login?token=...`) opens Telegram directly on this same phone to approve
            // without needing a second device's camera.
            if source == "telegram", data.hasPrefix("tg://login?") {
                self.init(
                    title: "Approve in \(label)",
                    lead:
                        "Tap below to open \(label) on this phone and approve, or scan this code from another device.",
                    link: .joining, lines: lines, content: .qrCode(data),
                    button: "Open \(label)", act: .openApp, otherFlow: step.fallbackFlow)
            } else {
                self.init(
                    title: "Scan this with \(label)", lead: words, link: .joining, lines: lines, content: .qrCode(data),
                    button: nil, act: .close, otherFlow: step.fallbackFlow)
            }
        case (.nothing, _), (_, nil):
            if source == "whatsapp" {
                self.init(
                    title: "Connecting to \(label)…", lead: "Finishing pairing with your phone.",
                    link: .joining, lines: lines, button: "Connecting", act: .close, isBusy: true)
            } else {
                self.init(
                    title: "Signing in to \(label)", lead: words.isEmpty ? "Life is waiting for \(label)." : words,
                    link: .joining, lines: lines, button: "Connecting", act: .close, isBusy: true,
                    otherFlow: step.fallbackFlow)
            }
        case (_, let data?):
            let opens = NetworkReconnectWords.appURL(of: source) != nil
            self.init(
                title: "Type this in \(label)", lead: words, link: .joining, lines: lines, content: .code(data),
                button: opens ? "Copy and open \(label)" : "Copy the code", act: .copyCode,
                otherFlow: step.fallbackFlow)
        }
    }

    private static let linePassword = "Your computer keeps your LINE password, so it can sign in again."

    /// A network whose own page he signs in on: the password stays there, the session is what Life uses.
    public static func webPassword(_ label: String) -> String {
        "Your password goes to \(label), not to Life. Life then uses that sign-in to read your chats and send what you approve."
    }

    /// Where his password goes: a network's own page keeps it; LINE's form is kept on his computer (`rememberForm`).
    private static func sendingLead(_ source: String, label: String) -> String {
        switch source {
        case "instagram", "messenger", "linkedin": webPassword(label)
        case "line": linePassword
        case "whatsapp": "Life is asking \(label) for your code."
        default: "Life is connecting \(label)."
        }
    }

    /// What his computer says of its Messages, iMessage having no sign-in of Life's.
    public enum Messages: Hashable, Sendable {
        /// Never opened there: there is nothing to read.
        case notSetUp
        /// Only Full Disk Access is missing: whether Messages is set up can't be told before it.
        case needsAccess
        /// It is there, with no message in it yet.
        case empty
        case found
        /// Nothing says yet, or why it can't be read.
        case unknown(String?)

        public init(_ integration: Integration?) {
            guard let integration else {
                self = .unknown(nil)
                return
            }
            self =
                if integration.storeAbsent == true { .notSetUp } else if integration.needsFullDiskAccess {
                    .needsAccess
                } else if integration.isFullDiskAccessUnread {
                    .unknown(integration.why)
                } else {
                    switch integration.state {
                    case .working: .found
                    case .connecting: .empty
                    case .off, .waitingOnUser, .broken, .unknown: .unknown(integration.why)
                    }
                }
        }

        fileprivate var lead: String? {
            switch self {
            case .notSetUp: "Messages isn’t set up on your computer yet."
            case .needsAccess: "Life needs Full Disk Access on your computer to read Messages."
            case .empty: "Life found no messages on your computer yet."
            case .found: nil
            case .unknown(let why): why
            }
        }

        /// What is left to do at the computer, `mark` on the step he is at: only what was found is ticked.
        fileprivate func lines(_ mark: FinishLine.Mark) -> [FinishLine] {
            let last = FinishLine("Messages come in by themselves", .next)
            if self == .needsAccess { return [FinishLine("Turn on Full Disk Access for Life", mark), last] }
            let isThere = self == .empty
            return [
                FinishLine("Open Messages on your computer", isThere ? .done : mark),
                FinishLine("Sign in with your Apple Account", isThere ? mark : .next), last,
            ]
        }
    }

    /// His look for it from here.
    public enum MessagesLook: Hashable, Sendable {
        case notYet, looking
        /// Looked again; why the computer couldn't be asked, when it couldn't.
        case looked(String?)
    }

    /// iMessage: Messages is set up on the computer, then Life looks for it.
    public init(messages: Messages, look: MessagesLook = .notYet, label: String) {
        switch (look, messages) {
        case (.looking, _):
            self.init(
                title: "Looking for Messages", lead: "Life looks for your messages on the computer.", link: .joining,
                lines: messages.lines(.now), button: "Connecting", act: .lookAgain, isBusy: true)
        case (.looked(let why?), _):
            self.init(
                title: "\(label) didn’t connect", lead: why, link: .apart, lines: messages.lines(.stopped),
                button: "Try again", act: .lookAgain)
        case (_, .found):
            self.init(
                title: "\(label) is connected", lead: "New messages come in from now on.", link: .joined, lines: [],
                button: "Done", act: .close)
        case (.looked(nil), _):
            self.init(
                title: "\(label) didn’t connect", lead: messages.lead ?? "Your computer hasn’t said why.",
                link: .apart, lines: messages.lines(.stopped), button: "Try again", act: .lookAgain)
        case (.notYet, _):
            let gain = "Life can then read your \(label) chats, and send what you approve."
            self.init(
                title: "Sign in to \(label)", lead: messages == .needsAccess ? messages.lead ?? gain : gain,
                link: .apart, lines: messages.lines(.now), button: "Check again", act: .lookAgain)
        }
    }
}
