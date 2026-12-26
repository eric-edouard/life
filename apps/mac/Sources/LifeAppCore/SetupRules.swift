import Foundation
import LifeAppWire

/// Setup's steps, each drawn by its own view (`SetupSteps/`) and skipped once its answer is known. Their order, and
/// which a link opens, are the setup catalog's (`SetupCatalog`, the server's `SETUP_CATALOG`).
public enum SetupStep: String, Sendable {
    case computer
    case fullDiskAccess = "full_disk_access"
    case computerScreen = "computer_screen"
    case unlock
    case you
    case ai
    case langs
    case sources
    case messaging
    case far
    case power
    case backup
    case move
    case pair
    case address
    case agents
    case voice

    /// The first-run steps in the order he meets them.
    public static func firstRun(_ catalog: SetupCatalog) -> [SetupStep] {
        catalog.firstRunPages.compactMap(Self.init(rawValue:))
    }

    /// The step a link or the menu opens setup at: only a page the catalog says opens from outside.
    public static func opened(_ id: String?, _ catalog: SetupCatalog) -> SetupStep? {
        guard let id, catalog.outsidePages.contains(id) else { return nil }
        return SetupStep(rawValue: id)
    }

    /// Unanswered first-run steps, plus an explicitly opened page (including outside-only pages).
    public static func live(firstRun: [SetupStep], explicit: SetupStep?, isKnown: (SetupStep) -> Bool) -> [SetupStep] {
        var steps = firstRun.filter { $0 == explicit || !isKnown($0) }
        if let explicit, !steps.contains(explicit) {
            steps.append(explicit)
        }
        return steps
    }

    /// The step shown: an explicitly opened outside page stays active; otherwise the reached first-run step, or once
    /// its answer is known, the next first-run step still unanswered. Required Full Disk Access cannot be bypassed by
    /// an explicit jump or saved step while it remains unanswered in `firstRun`. An obsolete saved step outside
    /// `firstRun` falls back cleanly to the first live step.
    public static func shown(
        reached: SetupStep, firstRun: [SetupStep], explicit: SetupStep? = nil, live: [SetupStep]
    ) -> SetupStep {
        if firstRun.contains(.fullDiskAccess), live.contains(.fullDiskAccess),
            reached != .computer, reached != .move, explicit != .computer, explicit != .move
        {
            return .fullDiskAccess
        }
        if let explicit, explicit == reached, live.contains(explicit) { return explicit }
        guard let at = firstRun.firstIndex(of: reached) else { return live.first ?? .pair }
        return firstRun[at...].first { live.contains($0) } ?? live.first ?? .pair
    }

    /// The live step `by` steps from `step`, held to the first and last; nil when `step` isn't live.
    public static func moved(from step: SetupStep, by: Int, live: [SetupStep]) -> SetupStep? {
        guard let at = live.firstIndex(of: step) else { return nil }
        return live[min(max(at + by, 0), live.count - 1)]
    }
}

/// His phone number as setup takes it.
public enum PhoneNumber {
    /// The server's `E164_PHONE` (`apps/server/src/host/setup/init.ts`), checked by
    /// `macMirrorsTheServersPairingAndPhoneRules`.
    internal static let e164: String = #"^\+\d{6,15}$"#

    /// Strips spaces and punctuation from a phone input.
    public static func cleaned(_ raw: String) -> String {
        raw.trimmed.replacingOccurrences(of: #"[\s().-]+"#, with: "", options: .regularExpression)
    }

    /// Whether what he typed can't be a phone: blank is fine (it is optional); else E.164 (`+<6–15 digits>`) once cleaned.
    public static func isInvalid(_ raw: String) -> Bool {
        guard !raw.trimmed.isEmpty else { return false }
        return cleaned(raw).range(of: e164, options: .regularExpression) == nil
    }
}

extension String {
    /// The words without the blank lines a command's output carries.
    public var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
