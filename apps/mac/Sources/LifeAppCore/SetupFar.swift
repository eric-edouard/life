import Foundation
import LifeAppWire
import LifeWire

extension Setup {
    // MARK: - Step 7: how far back

    /// The range "How far back" would read from: Life's pick from the server until he picks another.
    public var farPicked: Integration.HowFarBack.Choice? {
        aiIntegration?.howFarBack?.choice(for: far)
    }

    /// The sources and messaging apps that already hold something, and what: the tile above the ranges.
    public var holdingSources: [Integration] {
        supervisor.integrations.filter {
            ($0.group == .sources || $0.group == .messaging) && $0.isSwitchedOn && $0.holds != nil
        }
    }

    /// A range tapped: it shows chosen at once, and the answer names it.
    public func select(far day: String) { far = day }

    /// "How far back" answered: the day he picked goes into the settings, which the night reads from there on. A write the
    /// helper refused keeps the step, with its words.
    public func read(from day: String) async {
        far = day
        let next = SetupStep.moved(from: step, by: 1, live: live)
        guard await writeSetting("backfillFrom", day) else { return }
        await supervisor.refresh()
        if let next { explicit = nil; keep(next) }
    }

    /// The answer names the range he picked, or Continue when no sources are turned on yet.
    public var farAnswer: String? {
        if !hasEnabledSources { return "Continue" }
        guard let choices = aiIntegration?.howFarBack?.choices, let chosen = farPicked,
            let at = choices.firstIndex(where: { $0.from == chosen.from }),
            catalog?.farAnswers.indices.contains(at) == true
        else { return nil }
        return catalog?.farAnswers[at]
    }

    public func submitFar() async {
        if !hasEnabledSources {
            advance()
            return
        }
        guard let from = farPicked?.from else { return }
        await read(from: from)
    }
}

extension Setup {
    /// The same account requirement applies in setup and in the menu after setup.
    public var canImportWhatsApp: Bool { Self.canImportWhatsApp(supervisor.integrations) }

    public static func canImportWhatsApp(_ integrations: [Integration]) -> Bool {
        integrations.contains {
            $0.id == "network:whatsapp" && $0.isSwitchedOn && $0.bridgeLinked == true
        }
    }

    /// The first pass offers history alongside the range. Returning users can open it in Messaging
    /// even when the saved range removes How far back from setup.
    public var showsWhatsAppHistoryInMessaging: Bool {
        canImportWhatsApp && (explicit == .messaging || aiIntegration?.howFarBack?.picked != nil)
    }

    public struct WhatsAppHistory: Decodable {
        public enum Phase: String, Decodable {
            case ready, copying, access, missing, unverified, disconnected, failed, done
        }
        public let phase: Phase
        public let added: Int
    }

    /// The helper only queues work. Closing setup leaves the archive process to finish.
    public func whatsAppHistory(start: Bool) async -> WhatsAppHistory? {
        let answer = await host.run(["archive", "whatsapp-history", start ? "start" : "status"])
        guard case .success(let status) = HelperRead.parse(WhatsAppHistory.self, code: answer.code, out: answer.out)
        else { return nil }
        if status.phase == .done { await supervisor.refresh() }
        return status
    }
}
