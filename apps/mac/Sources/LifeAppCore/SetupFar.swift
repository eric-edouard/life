import Foundation
import LifeAppWire
import LifeWire

extension Setup {
    // MARK: - Step 7: how far back

    /// The range "How far back" would read from: requires a current estimate, and never pre-selects a paid choice
    /// without explicit user selection.
    public var farPicked: Integration.HowFarBack.Choice? {
        guard isFarEligible, let howFarBack = aiIntegration?.howFarBack, !howFarBack.choices.isEmpty else { return nil }
        if let far {
            return howFarBack.choices.first { $0.from == far }
        }
        guard let suggested = howFarBack.choice(for: nil) else { return nil }
        return suggested.usd == nil ? suggested : nil
    }

    /// The sources and messaging apps that already hold something, and what: the tile above the ranges.
    public var holdingSources: [Integration] {
        supervisor.integrations.filter {
            ($0.group == .sources || $0.group == .messaging) && $0.isSwitchedOn && $0.holds != nil
        }
    }

    /// A range tapped: it shows chosen at once, and the answer names it.
    public func select(far day: String) {
        guard !savingFar else { return }
        far = day
    }

    /// "How far back" answered: the day he picked goes into the settings, which the night reads from there on. A write the
    /// helper refused keeps the step, with its words.
    public func read(from day: String) async {
        guard !savingFar else { return }
        savingFar = true
        defer { savingFar = false }
        far = day
        let isExplicitVisit = inSourceFlow || explicit != nil
        let liveNow = live
        let isLast = step == liveNow.last
        let next = SetupStep.moved(from: step, by: 1, live: liveNow)
        guard await writeSetting("backfillFrom", day) else { return }
        await supervisor.refresh()
        guard step == .far else { return }
        if isExplicitVisit || isLast {
            advance()
        } else if let next {
            explicit = nil
            keep(next)
        }
    }

    /// The answer names the range he picked, or Continue when no readable inputs are connected yet.
    public var farAnswer: String? {
        if savingFar { return "Saving your choice…" }
        if !hasReadableConnectedInput, isMemoryAIReady { return "Continue" }
        guard let choices = aiIntegration?.howFarBack?.choices, let chosen = farPicked,
            let at = choices.firstIndex(where: { $0.from == chosen.from }),
            catalog?.farAnswers.indices.contains(at) == true
        else { return nil }
        return catalog?.farAnswers[at]
    }

    public func submitFar() async {
        guard isMemoryAIReady, !savingFar else { return }
        if !hasReadableConnectedInput {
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

    /// The helper only queues work. Closing setup leaves the archive process to finish.
    public func whatsAppHistory(start: Bool) async -> WhatsAppHistory? {
        let answer = await host.run(["archive", "whatsapp-history", start ? "start" : "status"])
        guard case .success(let status) = HelperRead.parse(WhatsAppHistory.self, code: answer.code, out: answer.out)
        else { return nil }
        if status.phase == .done { await supervisor.refresh() }
        return status
    }
}
