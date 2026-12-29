import Foundation
import Library
import LifeTransport
import LifeWire

extension LifeStore {
    /// Checks `GET /live-voice` and remembers the answer per paired Life so the first frame is right.
    /// Network or server errors change nothing.
    func refreshLiveVoice() async {
        guard let target = pairedTarget, let connector = api as? MCPLifeAPI else { return }
        do {
            let info = try await connector.liveVoice(for: target)
            guard pairedTarget == target else { return }
            liveVoiceInfo = info
            LiveVoicePresenceCache().write(info, for: target)
        } catch {
            // Errors leave the remembered presence unchanged.
        }
    }

    /// Loads the remembered `GET /live-voice` presence for the active pairing target on launch or pairing change.
    func restoreRememberedLiveVoice(for target: PairingTarget) {
        liveVoiceVoices = []
        liveVoiceInfo = LiveVoicePresenceCache().read(for: target)
    }

    /// Clears remembered live voice presence and voice list when unpaired.
    func clearRememberedLiveVoice() {
        liveVoiceVoices = []
        liveVoiceInfo = nil
    }

    /// Starts a live voice conversation on the active pairing, opening the mic at the tap and buffering until `ready`.
    func startLiveVoice(
        greets: Bool,
        library: LibraryStore?,
        onPlaybackQuietPiece: (@MainActor (Date, Date) async -> Void)? = nil
    ) {
        #if DEBUG
            if let demo = liveVoiceDemoDriver {
                liveVoiceSession.start(greets: greets, network: demo.network, audio: demo.audio)
                return
            }
        #endif
        guard liveVoiceInfo != nil, let target = pairedTarget, let connector = api as? MCPLifeAPI else { return }
        let network = MCPLiveVoiceNetwork(api: connector, target: target)
        let audio = LiveVoiceAudioIO()
        let playbackQuiet = LiveVoiceQuietStretch(library: library, onPiece: onPlaybackQuietPiece)
        liveVoiceSession.start(
            greets: greets,
            network: network,
            audio: audio,
            onPlaybackChanged: { isPlaying in
                playbackQuiet.setPlaying(isPlaying)
            }
        )
    }

    /// Lists voices for the enabled live voice plugin (`GET /live-voice/voices`).
    func readLiveVoiceVoices() async throws -> [LiveVoiceVoice] {
        #if DEBUG
            if let demoVoices = liveVoiceDemoVoices {
                return demoVoices
            }
        #endif
        guard let target = pairedTarget, let connector = api as? MCPLifeAPI else { return [] }
        return try await connector.liveVoiceVoices(for: target)
    }

    /// Refreshes the in-memory voice list for the enabled live voice plugin (`GET /live-voice/voices`).
    @discardableResult
    func refreshLiveVoiceVoices() async throws -> [LiveVoiceVoice] {
        let loaded = try await readLiveVoiceVoices()
        liveVoiceVoices = loaded
        return loaded
    }

    /// Returns the human-readable voice name for a stored voice id, or nil until known (never a raw id).
    func liveVoiceName(for id: String?) -> String? {
        guard let id, !id.isEmpty else { return nil }
        return liveVoiceVoices.first { $0.id.lowercased() == id.lowercased() }?.name
    }

    /// Fetches one voice's WAV sample (`GET /live-voice/voices/:id/sample`).
    func readLiveVoiceSample(voiceId: String) async throws -> Data {
        guard let target = pairedTarget, let connector = api as? MCPLifeAPI else { return Data() }
        return try await connector.liveVoiceSample(voiceId: voiceId, for: target)
    }

    /// Checks whether a thread entry should start live voice on notification tap (flagged and under 60 s old).
    func shouldStartLiveVoice(for entry: ThreadWireEntry) -> Bool {
        guard entry.startsLiveVoice == true else { return false }
        let reference = entry.answeredAt ?? entry.at
        let age = now().timeIntervalSince(reference)
        return age >= -5 && age < 60
    }
}
