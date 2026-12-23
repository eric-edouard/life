import LifeNavigation
import LifeWire

/// Signing in to one messaging app from this phone: what to show and to say at each point of it (pure).
public struct NetworkSignInStage: Equatable, Sendable {
    /// What the one button does.
    public enum Act: Equatable, Sendable {
        case close, copyCode, lookAgain, start, submit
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
        _ source: String, label: String, phase: NetworkReconnectStore.Phase, hasBegun: Bool = false,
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

        switch phase {
        case .idle:
            self.init(
                title: "Sign in to \(label)", lead: gain, link: .apart, lines: lines(.now, .next, .next),
                button: start, act: .start)
        case .starting:
            self.init(
                title: "Sign in to \(label)",
                lead: isFirstNetwork
                    ? "Your computer installs what messaging needs first. It can take a few minutes." : gain,
                link: .joining, lines: lines(.now, .next, .next), button: "Connecting", act: .start, isBusy: true)
        case .step(let step):
            self.init(
                title: "Sign in to \(label)", lead: step.instructions.flatMap { $0.isEmpty ? nil : $0 } ?? gain,
                link: .apart, lines: lines(.now, .next, .next), content: .form(step),
                button: takesCode ? start : "Continue", act: .submit, otherFlow: step.fallbackFlow)
        case .sending:
            self.init(
                title: "Signing in to \(label)", lead: Self.sendingLead(source, label: label), link: .joining,
                lines: takesCode ? lines(.now, .next, .next) : lines(.done, .now, .next), button: "Connecting",
                act: .submit, isBusy: true)
        case .waiting(let step):
            self.init(waiting: step, source, label: label, lines: lines(.done, .now, .next))
        case .failed(let why):
            self.init(
                title: "\(label) didn’t connect", lead: why, link: .apart,
                lines: hasBegun ? lines(.done, .stopped, .next) : lines(.stopped, .next, .next),
                button: "Try again", act: .start)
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
            self.init(
                title: "Scan this with \(label)", lead: words, link: .joining, lines: lines, content: .qrCode(data),
                button: nil, act: .close, otherFlow: step.fallbackFlow)
        case (_, let data?):
            let opens = NetworkReconnectWords.appURL(of: source) != nil
            self.init(
                title: "Type this in \(label)", lead: words, link: .joining, lines: lines, content: .code(data),
                button: opens ? "Copy and open \(label)" : "Copy the code", act: .copyCode,
                otherFlow: step.fallbackFlow)
        case (_, nil):
            self.init(
                title: "Signing in to \(label)", lead: words.isEmpty ? "Life is waiting for \(label)." : words,
                link: .joining, lines: lines, button: "Connecting", act: .close, isBusy: true,
                otherFlow: step.fallbackFlow)
        }
    }

    /// Where his password goes: a network's own page keeps it; LINE's form is kept on his computer (`rememberForm`).
    private static func sendingLead(_ source: String, label: String) -> String {
        switch source {
        case "instagram", "messenger", "linkedin": "Your password goes to \(label), not to Life."
        case "line": "Your computer keeps your LINE password, so it can sign in again."
        case "whatsapp": "Life is asking \(label) for your code."
        default: "Life is connecting \(label)."
        }
    }

    /// Whether his computer has Messages to read, as he set it up there. iMessage has no sign-in of Life's.
    public enum Messages: Hashable, Sendable {
        case absent, found, looking
        /// Looked for again, and still not there; why, when Life knows.
        case stillAbsent(String?)
    }

    /// iMessage: Messages is set up on the computer, then Life looks for it.
    public init(messages: Messages, label: String) {
        func lines(_ first: FinishLine.Mark, _ second: FinishLine.Mark) -> [FinishLine] {
            [
                FinishLine("Open Messages on your computer", first),
                FinishLine("Sign in with your Apple Account", second),
                FinishLine("Messages come in by themselves", .next),
            ]
        }
        switch messages {
        case .absent:
            self.init(
                title: "Sign in to \(label)",
                lead: "Life can then read your \(label) chats, and send what you approve.", link: .apart,
                lines: lines(.now, .next), button: "Check again", act: .lookAgain)
        case .looking:
            self.init(
                title: "Looking for Messages", lead: "Life looks for your messages on the computer.", link: .joining,
                lines: lines(.done, .now), button: "Connecting", act: .lookAgain, isBusy: true)
        case .stillAbsent(let why):
            self.init(
                title: "\(label) didn’t connect", lead: why ?? "Life found no messages on your computer yet.",
                link: .apart, lines: lines(.done, .stopped), button: "Try again", act: .lookAgain)
        case .found:
            self.init(
                title: "\(label) is connected", lead: "New messages come in from now on.", link: .joined, lines: [],
                button: "Done", act: .close)
        }
    }
}
