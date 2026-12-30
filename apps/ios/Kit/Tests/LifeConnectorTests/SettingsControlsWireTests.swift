import Foundation
import LifeWire
import Testing

@Suite("Settings controls wire & formatting (Gaps 71, 116, 124)")
struct SettingsControlsWireTests {
    @Test func historyEstimateFormatsSmallAndLargeValuesWithoutZero() {
        let tiny = HistoryEstimate(
            from: "2026-10-01", hours: 0.2, tokens: 1200, usd: 0.002,
            engine: "openrouter", engineLabel: "OpenRouter", isBilled: true
        )
        #expect(tiny.durationDisplay.prefix == "Takes under")
        #expect(tiny.durationDisplay.figure == "1 hour")
        #expect(tiny.costDisplay.figure == "< $0.01")
        #expect(tiny.costDisplay.note == "On OpenRouter")

        let medium = HistoryEstimate(
            from: "2025-12-29", hours: 3.2, tokens: 6_400_000, usd: 4.2,
            engine: "openrouter", engineLabel: "OpenRouter", isBilled: true
        )
        #expect(medium.durationDisplay.prefix == "Takes about")
        #expect(medium.durationDisplay.figure == "3 hours")
        #expect(medium.costDisplay.figure == "$4.20")

        let sub = HistoryEstimate(
            from: "2025-12-29", hours: 14.4, tokens: 28_800_000, usd: nil,
            engine: "claude", engineLabel: "Claude", isBilled: false
        )
        #expect(sub.durationDisplay.figure == "14 hours")
        #expect(sub.costDisplay.figure == "No extra")
        #expect(sub.costDisplay.note == "In your Claude plan")
    }

    @Test func speechModelsAndNetworkRemoveDecode() throws {
        let settingsJson = Data(
            #"""
            {"sections":[],"settings":[],"speechModels":{"state":"needs_consent","mode":"full","downloadBytes":1783311295,"requiredFreeGb":6}}
            """#.utf8)
        let view = try JSONDecoder().decode(SettingsView.self, from: settingsJson)
        #expect(view.speechModels?.state == "needs_consent")
        #expect(view.speechModels?.mode == "full")
        #expect(view.speechModels?.requiredFreeGb == 6)

        let removeJson = Data(
            #"{"network":"whatsapp","label":"WhatsApp","removed":true,"logoutWarning":"timeout"}"#.utf8)
        let reply = try JSONDecoder().decode(NetworkRemoveReply.self, from: removeJson)
        #expect(reply.removed)
        #expect(reply.logoutWarning == "timeout")
    }
}
