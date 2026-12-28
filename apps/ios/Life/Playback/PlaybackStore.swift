import LifeMessaging
import LifeWire
import AVFoundation
import UniformTypeIdentifiers
import AudioPipeline
import Library
import Observation
import Timeline
import ServerAPI

/// Plays one recording, app-wide, on one `AVPlayer`: the cut of a voice a card asks about (a file), or a chat's voice
/// note (its bytes, from memory: nothing of it on disk). Played out loud, the Pendant hears
/// it, so the span is kept from transcription (`PlaybackQuiet`): stored in the library, where the uploader leaves its
/// audio out, and sent to the server when it closes.
@Observable
final class PlaybackStore {
    /// What the player is doing, kept in step with it: it also pauses on its own (end, interruption, route change).
    private(set) var isPlaying = false {
        didSet { updateQuiet() }
    }

    /// Which recording plays (the caller's id), so one lights at a time; `nil` once stopped.
    private(set) var playingID: String?
    /// The length of the chat note playing (`play(_:at:id:read:)`), in seconds, once read off its bytes or, when they
    /// don't say, its player item: Life sends none yet.
    private(set) var duration: Double?
    /// Where the player is in the file, in seconds, about 30 times a second while it plays; the split stays when paused.
    private(set) var position: Double = 0

    /// Where what he hears is: the player's time less the route's output latency (a Bluetooth route plays a few tenths
    /// of a second behind the player's clock), so words lit along the audio light as they are heard.
    var heardPosition: Double { max(position - AVAudioSession.sharedInstance().outputLatency, seekStart) }

    /// How fast it plays (1, 1.5 or 2), kept across pause, resume and seek; back to 1 once stopped or another plays.
    private(set) var rate: Float = 1

    /// Where a seek begins: the player reports its time before the seek lands, and the position never shows less.
    @ObservationIgnored private var seekStart: Double = 0
    @ObservationIgnored private let sync: SyncStore?
    @ObservationIgnored private let library: LibraryStore?
    @ObservationIgnored private let player = PlaybackStore.makePlayer()
    @ObservationIgnored private var observers: [Any] = []
    @ObservationIgnored private var statusWatch: Task<Void, Never>?
    /// Told when the clip plays to its end; a stop forgets it.
    @ObservationIgnored private var onEnded: (() -> Void)?
    /// Fires when the clip reaches its `forwardPlaybackEndTime` or the file's end.
    @ObservationIgnored private var itemEnd: NSObjectProtocol?
    /// Playing out loud, the Pendant hears it: the span is kept from transcription (`PlaybackQuiet`).
    private var quiet = PlaybackQuiet()
    /// The Pendant hears this phone's sound now, so what it hears goes to no ask.
    var isHeardByPendant: Bool { quiet.openedAt != nil }
    @ObservationIgnored private var outLoud = PlaybackStore.routeIsOutLoud()
    /// Stores the spans one after another, so a stale guess never lands after the span's end.
    @ObservationIgnored private var quietSaves: Task<Bool, Never>?
    /// Its turn at the audio session: a dictation taking it stops the clip.
    @ObservationIgnored private var lease: AudioSessionOwner.Lease?

    @ObservationIgnored private var speech: SpokenPhrase?
    @ObservationIgnored private var phraseID: UUID?
    @ObservationIgnored private var quietRefresh: Task<Void, Never>?
    @ObservationIgnored private let speechDeadline = SpeechDeadline()

    init(library: LibraryStore?, sync: SyncStore?) {
        self.library = library
        self.sync = sync
        statusWatch = Task { [weak self, player] in
            for await status in Observations({ player.timeControlStatus }) {
                self?.isPlaying = status != .paused
            }
        }
        observeRoute()
        observers.append(
            player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 30), queue: .main) {
                [weak self] time in
                MainActor.assumeIsolated {
                    guard let self, time.isNumeric else { return }
                    self.position = max(time.seconds, self.seekStart)
                    // A note whose bytes didn't say its length: the player's item does once it reads it.
                    if self.duration == nil, let length = self.player.currentItem?.duration, length.isNumeric {
                        self.duration = length.seconds
                    }
                }
            })
    }

    private func takePlayback() -> Bool {
        do {
            lease = try AudioSessionOwner.shared.take(.playback) { [weak self] in self?.stop() }
            return true
        } catch {
            _ = report(error)
            return false
        }
    }

    func speak(_ text: String, language: String, id: UUID) {
        guard library != nil, takePlayback() else { return }
        let speech = SpokenPhrase { [weak self] finished in
            if self?.speech === finished { self?.stop() }
        }
        self.speech = speech
        phraseID = id
        outLoud = Self.routeIsOutLoud()
        updateQuiet()
        let openedAt = quiet.openedAt
        let save = quietSaves
        Task {
            let saved = await save?.value
            guard self.speech === speech else { return }
            guard saved == true, quiet.openedAt == openedAt,
                speechDeadline.canSpeak
            else {
                stop()
                return
            }
            speech.say(text, language: language)
        }
    }

    func stopPhrase(_ id: UUID) {
        if phraseID == id { stop() }
    }

    /// Plays a read-along's audio from `seconds` into its passage, the one loader for a card's clip (its job's file) and a
    /// chat's voice note (`read` gives its bytes, played from memory). Already playing as `id`, it seeks there instead.
    /// `false` when the audio can't be had or played.
    func play(
        _ source: ReadAlongSource, at seconds: Double, id: String, read: ((String) async throws -> Data)? = nil,
        notKept: () -> Void = {}
    ) async -> Bool {
        if playingID == id {
            seek(to: source.start + seconds)
            resume()
            return true
        }
        switch source.audio {
        case .clip(let job, let from, let to):
            let file: URL
            do {
                guard let url = try await ClipAudio.file(job, client: sync?.client), !Task.isCancelled else {
                    return false
                }
                file = url
            } catch ServerClient.ClientError.server(404, _, _) {
                if !Task.isCancelled { notKept() }
                return false
            } catch { return false }
            duration = nil
            let length = to > from ? max(0, to - from - seconds) : nil
            return play(file, from: from + seconds, for: length, id: id)
        case .chatFile(let token):
            guard let data = try? await read?(token), !Task.isCancelled else { return false }
            let asset = MemoryAudioAsset(data)
            duration = (try? await asset.load(.duration)).flatMap { $0.isNumeric ? $0.seconds : nil }
            return play(AVPlayerItem(asset: asset), from: seconds, id: id, onEnd: nil)
        case nil:
            return false
        }
    }

    func playVoiceSample(_ sample: Data, id: String) async -> Bool {
        guard let type = UTType(filenameExtension: "ogg") else { return false }
        let asset = MemoryAudioAsset(sample, type: AVFileType(rawValue: type.identifier))
        guard (try? await asset.load(.isPlayable)) == true, !Task.isCancelled else { return false }
        return play(AVPlayerItem(asset: asset), from: 0, id: id, onEnd: nil)
    }

    /// Plays `file` from `start` seconds, and for `length` seconds when given (a clip is a span of its job's audio).
    /// `id` names the recording for whoever shows where it is (`playingID`).
    @discardableResult func play(
        _ file: URL, from start: Double = 0, for length: Double? = nil, id: String? = nil, onEnd: (() -> Void)? = nil
    ) -> Bool {
        play(AVPlayerItem.precise(url: file, end: length.map { start + max($0, 0) }), from: start, id: id, onEnd: onEnd)
    }

    private func play(_ item: AVPlayerItem, from start: Double, id: String?, onEnd: (() -> Void)?) -> Bool {
        // The app's one session, shared with dictation (the Pendant's capture is Bluetooth, not AVAudioSession).
        // Without its turn at the session nothing plays.
        guard takePlayback() else { return false }
        itemEnd.map(NotificationCenter.default.removeObserver)
        itemEnd = NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.end() } }
        // Another recording starts at 1: a note's speed (`setRate`) holds for that note only, while a seek in it keeps it.
        if id == nil || id != playingID { setRate(1) }
        player.replaceCurrentItem(with: item)
        playingID = id
        if start > 0 { seek(to: start) } else { (position, seekStart) = (0, 0) }
        onEnded = onEnd
        player.play()
        return true
    }

    /// An exact seek: a word tapped plays from that word, and the words light from where the audio really starts.
    func seek(to seconds: Double) {
        position = seconds
        seekStart = seconds
        player.seek(
            to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    /// Plays at `rate` now and on every resume or seek after, until stopped or another recording plays.
    func setRate(_ rate: Float) {
        self.rate = rate
        player.defaultRate = rate
        if player.timeControlStatus != .paused { player.rate = rate }
    }

    /// The clip played to its end (the span's or the file's), as against `stop`: tells whoever asked.
    private func end() {
        let done = onEnded
        stop()
        done?()
    }

    /// Holds the clip where it is: `playingID` and `position` stay, so its words keep their split.
    func pause() {
        player.pause()
    }

    /// Goes on from where `pause` held it.
    func resume() {
        player.play()
    }

    func stop() {
        if let speech {
            self.speech = nil
            speechDeadline.cancel()
            phraseID = nil
            speech.voice.stopSpeaking(at: .immediate)
        }
        onEnded = nil
        itemEnd.map(NotificationCenter.default.removeObserver)
        itemEnd = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
        setRate(1)
        // Close the old reservation synchronously, before another phrase takes the session.
        isPlaying = false
        playingID = nil
        duration = nil
        position = 0
        seekStart = 0
        lease.map(AudioSessionOwner.shared.release)
        lease = nil
    }

    /// Speaker, AirPlay or headphones: whether the Pendant hears it.
    private func observeRoute() {
        observers.append(
            NotificationCenter.default.addObserver(
                forName: AVAudioSession.routeChangeNotification, object: AVAudioSession.sharedInstance(), queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.outLoud = Self.routeIsOutLoud()
                    self.updateQuiet()
                }
            })
    }

    /// Opens, extends or closes the quiet span as the player and the route change, and stores it in the library,
    /// where the uploader leaves its audio out; a closed one is posted to the server through the outbox.
    private func updateQuiet() {
        let now = CaptureInstant(.now)
        let clockNow = ContinuousClock.now
        guard
            let update = quiet.update(
                outLoud: outLoud, isPlaying: isPlaying, isSpeaking: speech != nil, at: now)
        else { return }
        let seconds = update.span.lowerBound.distance(to: update.span.upperBound) / 1000
        switch update.change {
        case .opened:
            appEvent("playback.quiet_opened", ["route": Self.routeTypes()])
            quietRefresh = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(PlaybackQuiet.refreshMillis))
                    if !Task.isCancelled { self?.updateQuiet() }
                }
            }
        case .closed:
            quietRefresh?.cancel()
            appEvent("playback.quiet_closed", ["seconds": "\(seconds)"])
        case .extended: break
        }
        guard let library else { return }
        let previous = quietSaves
        let sync = sync
        let phrase = speech
        let deadline =
            clockNow + .milliseconds(PlaybackQuiet.speechMillisRemaining(until: update.span.upperBound, at: now))
        quietSaves = Task { [self] in
            _ = await previous?.value
            let saved: Bool
            do {
                try await library.setQuiet(.playback, update.span)
                saved = true
                if let phrase, self.speech === phrase, update.change != .closed {
                    speechDeadline.saved(until: deadline) { [weak self] in self?.stop() }
                }
            } catch {
                _ = report(error)
                saved = false
            }
            // Closed, it goes to the server too, in pieces it accepts. A crash while playing leaves the span on this
            // phone only: uploads still leave its audio out.
            guard update.change == .closed, let sync else { return saved }
            for piece in Self.pieces(of: update.span) {
                await sync.perform(.playbackQuiet(from: piece.lowerBound.date, to: piece.upperBound.date))
            }
            return saved
        }
    }

    /// The server keeps a quiet range of at most 11 minutes: a longer span goes as 10-minute pieces.
    nonisolated static func pieces(of span: Range<CaptureInstant>) -> [Range<CaptureInstant>] {
        stride(from: span.lowerBound.millis, to: span.upperBound.millis, by: 600_000).map {
            CaptureInstant(millis: $0)..<CaptureInstant(millis: min($0 + 600_000, span.upperBound.millis))
        }
    }

    private static func routeIsOutLoud() -> Bool {
        PlaybackQuiet.isOutLoud(
            AVAudioSession.sharedInstance().currentRoute.outputs.map { ($0.portType.rawValue, $0.portName) })
    }

    /// Output port types only: a device's name can carry the owner's.
    private static func routeTypes() -> String {
        AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType.rawValue).joined(separator: ",")
    }

    /// AVFoundation objects take part in Swift Observation only once `isObservationEnabled` is on, and it can only be
    /// turned on before the first `AVPlayer` exists. Off, `Observations` of the player's `timeControlStatus` never
    /// yields past its first value.
    private static func makePlayer() -> AVPlayer {
        if !AVPlayer.isObservationEnabled { AVPlayer.isObservationEnabled = true }
        let player = AVPlayer()
        player.actionAtItemEnd = .pause
        return player
    }
}

/// The synthesizer's completion belongs to this utterance even if another phrase already took its place.
private final class SpokenPhrase: NSObject, AVSpeechSynthesizerDelegate {
    @MainActor let voice = AVSpeechSynthesizer()
    let ended: @MainActor @Sendable (SpokenPhrase) -> Void

    @MainActor init(ended: @escaping @MainActor @Sendable (SpokenPhrase) -> Void) {
        self.ended = ended
    }

    @MainActor func say(_ text: String, language: String) {
        voice.delegate = self
        let phrase = AVSpeechUtterance(string: text)
        phrase.voice = AVSpeechSynthesisVoice(language: language)
        voice.speak(phrase)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in ended(self) }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in ended(self) }
    }
}
