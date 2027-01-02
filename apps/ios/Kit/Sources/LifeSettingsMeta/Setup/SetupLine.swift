import LifeWire
import LifeNavigation

/// Where a broken setup's fix is.
public enum SetupFix: Hashable, Sendable {
    case page(SettingsPath)
    case backup
    /// Its card, which says what no page here does: the PIN to confirm, or to open Life on his computer.
    case card

    /// Nil for a request that is not broken setup.
    public init?(_ request: RequestForOwner) {
        guard request.isBrokenSetup else { return nil }
        if let source = request.signInNetwork {
            self =
                request.phoneSignInNetwork == nil
                ? .card : .page(.reconnectNetwork(source: source, label: NetworkName.name(source)))
            return
        }
        switch request.ref {
        case "fix:broken/ai": self = .page(.ai(.memory))
        case "fix:broken/backup": self = .backup
        case "fix:broken/report": self = .page(.value(SettingsMap.nightlyReport))
        case "fix:broken/computer_screen": self = .page(.rememberedScreen)
        case "fix:broken/voice", "fix:broken/watcher": self = .card
        case let ref where ref.hasPrefix("fix:broken/card/"): self = .card
        case let ref where ref.hasPrefix("fix:phone-push/"): self = .page(.phone(.permissions))
        default: self = .page(.computerSetup)
        }
    }
}

/// The one line at the top of the chat while something Life needs is broken (`docs/design/2026-12-23-reminders/`).
public enum SetupLine: Equatable, Sendable {
    case problem(RequestForOwner)
    /// Several are one line, and open Settings.
    case several(Int)
    /// The last one works again: said for a moment.
    case fixed(String)

    /// Every broken setup of the read, put off or not: only its fix takes it away.
    public init?(_ read: ThreadRead?) {
        let broken = Self.broken(read)
        guard let first = broken.first else { return nil }
        self = broken.count == 1 ? .problem(first) : .several(broken.count)
    }

    private static func broken(_ read: ThreadRead?) -> [RequestForOwner] {
        (read?.cards ?? []).compactMap(\.requestForOwner).filter(\.isBrokenSetup)
    }

    /// The refs of everything the line speaks of.
    public static func refs(_ read: ThreadRead?) -> Set<String> { Set(broken(read).map(\.ref)) }

    /// `afterFix`, but nil when one of `refs` ended because he switched it off (`turnedOff`): the line just leaves.
    public func afterFix(of refs: Set<String>, turnedOff: Set<String>) -> SetupLine? {
        refs.isDisjoint(with: turnedOff) ? afterFix : nil
    }

    public var title: String {
        switch self {
        case .problem(let request): request.title
        case .several(let count): "\(count) things need you"
        case .fixed(let words): words
        }
    }

    /// What it says once nothing is broken any more; nil for a line already saying it.
    public var afterFix: SetupLine? {
        switch self {
        case .problem(let request):
            .fixed(request.signInNetwork.map { "\(NetworkName.name($0)) is back" } ?? "Working again")
        case .several: .fixed("Everything works again")
        case .fixed: nil
        }
    }
}
