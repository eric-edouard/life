import Foundation
import LifeAppWire
import Observation

/// The voice step: the owner reads one sentence near the pendant, plays what Life heard and says whether it is them. The
/// helper says what the step shows (`life voice owner-turns`) and nothing is saved before "That's me". It reads only while
/// the step shows in a window he can see, and every command has a time limit. Windows' twin is `setup-voice.js`.
@preconcurrency @MainActor @Observable
public final class SetupVoice {
    public enum Screen: Equatable, Sendable { case listen, confirm, known }

    static let pollEvery: Duration = .seconds(3)
    /// Past the helper's own limits (`teach-owner-voice.ts`).
    static let turnsLimit: Duration = .seconds(60)
    static let commandLimit: Duration = .seconds(45)

    public private(set) var screen: Screen = .listen
    public private(set) var notice: OwnerVoiceHeard.Notice?
    public private(set) var turn: OwnerVoiceTurn?
    /// When the wait shown began.
    public private(set) var waitingSince = Date()
    /// He heard the clip shown: only then can he say it is him.
    public private(set) var isPlayed = false
    public private(set) var isSaving = false
    /// Every recording is transcribed on this Mac, as last read: until it is, the step doesn't say so.
    public private(set) var isKeptHere = false
    /// The last answer couldn't be saved: he can give it again.
    public private(set) var saveFailed = false

    private let host: SetupHost
    /// From when a sentence counts: only what is said after it is ever offered.
    private var since = Date()
    /// Turns answered "Not me", or refused: never offered again.
    private var refused: Set<String> = []
    /// Why his last yes was refused, shown until something newer is heard.
    private var refusal: OwnerVoiceHeard.Notice?
    private var wav: Data?
    private var listening: Task<Void, Never>?

    init(host: SetupHost) { self.host = host }

    /// Whether setup should ask for his voice: Life answered, and doesn't know it.
    func isNeeded() async -> Bool {
        await readAnswer(["voice", "owner-state"], limit: Self.commandLimit, as: OwnerVoiceKnown.self)?.isKnown == false
    }

    func enter() {
        refused = []
        listen()
    }

    /// The step left or the window closed: its clip stops and nothing more is read.
    func stop() {
        listening?.cancel()
        listening = nil
        silence()
    }

    /// "Not me", or Back from the clip: nothing is saved, and the next sentence is waited for.
    func refuse() {
        if let turn { refused.insert(key(turn)) }
        listen()
    }

    public func play() {
        guard let turn else { return }
        if host.playClip(wav) {
            isPlayed = true
        } else {
            refused.insert(key(turn))
            listen(after: .init(id: "no_audio"))
        }
    }

    /// "That's me": the one write.
    public func confirm() async {
        guard let turn, isPlayed, !isSaving else { return }
        silence()
        isSaving = true
        saveFailed = false
        defer { isSaving = false }
        let json: String
        do { json = try HelperRead.json(Answer(turn)) } catch { saveFailed = true; return }
        let saved = await readAnswer(
            ["voice", "owner-confirm", json], limit: Self.commandLimit, as: OwnerVoiceConfirmed.self)
        guard self.turn == turn, screen == .confirm else { return }
        guard let saved else { saveFailed = true; return }
        if saved.state == "added" {
            screen = .known
        } else {
            refused.insert(key(turn))
            listen(after: .init(id: saved.reason ?? "no_audio"))
        }
    }

    private struct Answer: Encodable {
        let jobId: String
        let turnIndex: Int
        let start, end: Double
        init(_ turn: OwnerVoiceTurn) {
            (jobId, turnIndex, start, end) = (turn.jobId, turn.turnIndex, turn.start, turn.end)
        }
    }

    private func key(_ turn: OwnerVoiceTurn) -> String { "\(turn.jobId):\(turn.turnIndex)" }
    private func silence() { _ = host.playClip(nil) }

    private func listen(after why: OwnerVoiceHeard.Notice? = nil) {
        stop()
        since = Date()
        waitingSince = since
        (screen, notice, refusal, turn, wav) = (.listen, why, why, nil, nil)
        (isPlayed, saveFailed) = (false, false)
        listening = Task { [weak self, host] in
            while !Task.isCancelled {
                if host.isWindowVisible() { await self?.read() }
                guard self?.screen == .listen else { return }
                do { try await host.sleep(Self.pollEvery) } catch { return }
            }
        }
    }

    private func notify(_ next: OwnerVoiceHeard.Notice?) {
        if next?.id != notice?.id { waitingSince = Date() }
        notice = next
    }

    private func read() async {
        let from = since.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        let heard = await readAnswer(["voice", "owner-turns", from], limit: Self.turnsLimit, as: OwnerVoiceHeard.self)
        guard !Task.isCancelled else { return }
        isKeptHere = heard?.isKeptHere == true
        guard let heard else {
            notify(.init(id: "unread"))
            return
        }
        if heard.state == "ready" {
            screen = .known
            return
        }
        guard let next = heard.candidates.first(where: { !refused.contains(key($0)) }) else {
            notify(heard.notice ?? refusal)
            return
        }
        let clip = await readAnswer(
            ["voice", "owner-clip", next.jobId, String(next.turnIndex)], limit: Self.commandLimit,
            as: OwnerVoiceClip.self)
        guard !Task.isCancelled else { return }
        guard let clip else {
            notify(.init(id: "no_audio"))
            return
        }
        (turn, wav, screen) = (next, clip.wav, .confirm)
    }

    /// One `life voice` command's answer, or nil when it failed or took longer than `limit`: then its process is ended.
    private func readAnswer<T: Decodable>(_ args: [String], limit: Duration, as type: T.Type) async -> T? {
        var lines: [String] = []
        let command = Task { await host.stream(args) { lines.append($0) } }
        let deadline = Task {
            do { try await host.sleep(limit) } catch { return }
            command.cancel()
        }
        defer { deadline.cancel() }
        let code = await withTaskCancellationHandler {
            await command.value
        } onCancel: {
            command.cancel()
        }
        guard !command.isCancelled,
            case .success(let answer) =
                HelperRead.parse(type, code: code, out: lines.joined(separator: "\n"))
        else { return nil }
        return answer
    }
}

extension Setup {
    /// The quiet answer beside the cream one: "Skip for now" while listening, "Not me" on the clip.
    public var voiceQuietAnswer: String? {
        guard closingState == nil, let words = catalog?.teachVoice else { return nil }
        switch voice.screen {
        case .listen: return words.listen.skip
        case .confirm: return words.confirm.no
        case .known: return nil
        }
    }

    /// Back, and the quiet answer: from the clip to listening again, from the rest to the closing screen.
    public func leaveVoiceScreen() {
        guard !voice.isSaving else { return }
        if voice.screen == .confirm { voice.refuse() } else { leaveVoice() }
    }

    /// Whether setup goes on with the voice step: Life doesn't know his voice, and no backup key waits to be saved.
    func offersVoice() async -> Bool {
        guard supervisor.info?.backupKeyUnsaved != true else { return false }
        return await voice.isNeeded()
    }

    public func leaveVoice() {
        voice.stop()
        host.defaults.removeObject(forKey: Self.keptStep)
        closingState = (paired || supervisor.info?.phonePaired == true) ? .connected : .pairLater
    }
}
