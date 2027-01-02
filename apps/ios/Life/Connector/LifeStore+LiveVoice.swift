import Foundation
import Library
import LifeTransport
import LifeWire

extension LifeStore {
    /// Checks `GET /live-voice` and remembers the answer per paired Life so the first frame is right.
    /// Network or server errors change nothing.
    func refreshLiveVoice() async {
        guard let target = pairedTarget, let connector = api as? MCPLifeAPI else { return }
        let problem = liveVoiceSession.problem
        do {
            let info = try await connector.liveVoice(for: target)
            guard pairedTarget == target else { return }
            liveVoiceInfo = info
            LiveVoicePresenceCache().write(info, for: target)
            liveVoiceSession.settle(problem, by: info)
        } catch {
            // Errors leave the remembered presence unchanged.
        }
    }

    /// Keeps `key` on his computer once its provider takes it, or removes it (nil), then reads what that changed.
    func changeLiveVoiceKey(_ key: String?, of provider: String) async throws {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        guard let target = pairedTarget, let connector = api as? MCPLifeAPI else { throw URLError(.cancelled) }
        try await connector.changeLiveVoiceKey(key, of: provider, for: target)
        if key != nil, pairedTarget == target { liveVoiceSession.keyTaken(by: provider) }
        await refreshSettings()
        await refreshLiveVoice()
    }

    /// Loads the remembered `GET /live-voice` presence for the active pairing target on launch or pairing change.
    func restoreRememberedLiveVoice(for target: PairingTarget) {
        liveVoiceVoices.clear()
        liveVoiceInfo = LiveVoicePresenceCache().read(for: target)
    }

    /// Clears remembered live voice presence and voice list when unpaired.
    func clearRememberedLiveVoice() {
        liveVoiceVoices.clear()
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
                liveVoiceSession.start(
                    greets: greets,
                    network: demo.network,
                    audio: demo.audio,
                    readScreen: { [weak self] in self?.readScreenInFront() ?? .init() }
                )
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
            readScreen: { [weak self] in self?.readScreenInFront() ?? .init() },
            onPlaybackChanged: { isPlaying in
                playbackQuiet.setPlaying(isPlaying)
            }
        )
    }

    /// Whether live voice may start for thread entry `entry`: once, however many ways it reaches this app (its own ask's
    /// answer, a read of the thread, a tap on its notification), so ending the conversation never opens it again.
    func takeLiveVoiceAsk(_ entry: Int) -> Bool { liveVoiceAsksTaken.insert(entry).inserted }
}
