import Foundation
import Library
import LifeTransport
import LifeWire
import Observation

/// Live voice presence, voice catalog, session lifecycle, and provider key management for the active pairing.
@MainActor @Observable
final class LiveVoiceCoordinator {
    /// Whether a live voice is ready (`GET /live-voice`), remembered per paired Life so frame 0 is right.
    var info: LiveVoiceInfo?
    /// Active live voice conversation state machine.
    let session = LiveVoiceSession()
    @ObservationIgnored var asksTaken: Set<Int> = []
    #if DEBUG
        @ObservationIgnored var demoDriver: (network: any LiveVoiceNetwork, audio: any LiveVoiceAudio)?
    #endif
    @ObservationIgnored private var storedVoices: LiveVoiceVoices?
    @ObservationIgnored private weak var life: LifeStore?

    var voices: LiveVoiceVoices {
        guard let voices = storedVoices else {
            preconditionFailure("LiveVoiceCoordinator.bind(life:) must run before reading voices")
        }
        return voices
    }

    func bind(life: LifeStore) {
        self.life = life
        storedVoices = LiveVoiceVoices(life: life)
        session.onThreadChanged = { [weak life] in
            Task { await life?.refreshItems() }
        }
    }

    /// Checks `GET /live-voice` and remembers the answer per paired Life so the first frame is right.
    /// Network or server errors change nothing.
    func refresh() async {
        guard let life, let target = life.pairedTarget, let connector = life.api as? MCPLifeAPI else { return }
        let problem = session.problem
        do {
            let fetched = try await connector.liveVoice(for: target)
            guard life.pairedTarget == target else { return }
            info = fetched
            LiveVoicePresenceCache().write(fetched, for: target)
            session.settle(problem, by: fetched)
        } catch {
            // Errors leave the remembered presence unchanged.
        }
    }

    /// Keeps `key` on his computer once its provider takes it, or removes it (nil), then reads what that changed.
    func changeKey(_ key: String?, of provider: String) async throws {
        guard let life else { throw URLError(.cancelled) }
        if let why = life.whyOutOfReach { throw MCPError.failed(why) }
        guard let target = life.pairedTarget, let connector = life.api as? MCPLifeAPI else {
            throw URLError(.cancelled)
        }
        try await connector.changeLiveVoiceKey(key, of: provider, for: target)
        if key != nil, life.pairedTarget == target { session.keyTaken(by: provider) }
        await life.refreshSettings()
        await refresh()
    }

    /// Loads the remembered `GET /live-voice` presence for the active pairing target on launch or pairing change.
    func restoreRemembered(for target: PairingTarget) {
        storedVoices?.clear()
        info = LiveVoicePresenceCache().read(for: target)
    }

    /// Clears remembered live voice presence and voice list when unpaired.
    func clearRemembered() {
        storedVoices?.clear()
        info = nil
    }

    /// Starts a live voice conversation on the active pairing, opening the mic at the tap and buffering until `ready`.
    func start(
        greets: Bool,
        library: LibraryStore?,
        onPlaybackQuietPiece: (@MainActor (Date, Date) async -> Void)? = nil
    ) {
        guard let life else { return }
        #if DEBUG
            if let demo = demoDriver {
                session.start(
                    greets: greets,
                    network: demo.network,
                    audio: demo.audio,
                    readScreen: { [weak life] in life?.readScreenInFront() ?? .init() }
                )
                return
            }
        #endif
        guard info != nil, let target = life.pairedTarget, let connector = life.api as? MCPLifeAPI else { return }
        let network = MCPLiveVoiceNetwork(api: connector, target: target)
        let audio = LiveVoiceAudioIO()
        let playbackQuiet = LiveVoiceQuietStretch(library: library, onPiece: onPlaybackQuietPiece)
        session.start(
            greets: greets,
            network: network,
            audio: audio,
            readScreen: { [weak life] in life?.readScreenInFront() ?? .init() },
            onPlaybackChanged: { isPlaying in
                playbackQuiet.setPlaying(isPlaying)
            }
        )
    }

    /// Whether live voice may start for thread entry `entry`: once, however many ways it reaches this app (its own ask's
    /// answer, a read of the thread, a tap on its notification), so ending the conversation never opens it again.
    func takeAsk(_ entry: Int) -> Bool { asksTaken.insert(entry).inserted }
}
