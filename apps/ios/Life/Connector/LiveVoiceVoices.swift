import Foundation
import LifeTransport
import LifeWire
import Observation

/// The voices of the live voice plugin that is on, for its Settings pages: their list, names and samples.
/// Owned by `LifeStore` and injected beside it (`View.stores(in:)`).
@MainActor @Observable
internal final class LiveVoiceVoices {
    internal private(set) var all: [LiveVoiceVoice] = []

    #if DEBUG
        @ObservationIgnored internal var demo: [LiveVoiceVoice]?
    #endif

    @ObservationIgnored internal private(set) weak var life: LifeStore?

    internal init(life: LifeStore) {
        self.life = life
    }

    deinit {}

    /// Reads the list again (`GET /live-voice/voices`). A list that comes back after the pairing changed is dropped.
    internal func refresh() async throws {
        #if DEBUG
            if let demo {
                all = demo
                return
            }
        #endif
        guard let life, let target = life.pairedTarget, let connector = life.api as? MCPLifeAPI else { return }
        let loaded = try await connector.liveVoiceVoices(for: target)
        guard life.pairedTarget == target else { return }
        all = loaded
    }

    /// The name of a stored voice id, or nil until known: never the raw id.
    internal func name(for id: String?) -> String? {
        guard let id, !id.isEmpty else { return nil }
        return all.first { $0.id.lowercased() == id.lowercased() }?.name
    }

    /// One voice's WAV sample (`GET /live-voice/voices/:id/sample`), empty while no Life is paired.
    internal func sample(of voiceID: String) async throws -> Data {
        guard let life, let target = life.pairedTarget, let connector = life.api as? MCPLifeAPI else { return Data() }
        return try await connector.liveVoiceSample(voiceId: voiceID, for: target)
    }

    internal func clear() {
        all = []
    }
}
