import AudioPipeline
import CaptureTypes
import Foundation
import Glance
import HeyLife
import LifeThreadState
import ServerAPI
import Timeline

extension AppDelegate {
    func makeHeyLifeRun() -> HeyLifeRun {
        let (capture, sync, library, thread, api) = (capture, sync, library, life.thread, life.api)
        let (words, voice) = (capture.heyLifeLiveWords, capture.heyLifeDetector.voice)
        let live = life.liveVoice.session.hearing
        return HeyLifeRun(
            HeyLifeRun.Needs(
                now: { .now },
                sleep: { try await Task.sleep(for: .seconds($0)) },
                log: { appEvent($0, $1) },
                shown: { thread.heyLife.shown },
                isDictating: { sync.isDictating },
                isQuiet: { span in
                    live.overlaps(span)
                        || library?.isQuietNow(
                            overlapping: CaptureInstant(span.lowerBound)..<CaptureInstant(span.upperBound))
                            == true
                },
                listen: { [weak self] isOn in
                    guard isOn else { return capture.heyLifeDetector.setOnLevel(nil) }
                    capture.heyLifeDetector.setOnLevel { [weak self] level, at, start, frames, pcm in
                        Task { @MainActor in
                            self?.heyLifeRun.heardPage(level: level, at: at, start: start, frames: frames, pcm: pcm)
                        }
                    }
                },
                retained: { HeyLifeLiveWords.decode(words.retainedChunks(since: $0)) },
                frames: { voice.hear($0, start: $1).frames },
                followWords: { [weak self] ask, since, isContinuation, rehearOnce in
                    words.follow(
                        listening: ask, since: since, isContinuation: isContinuation, rehearOnce: rehearOnce,
                        hear: { ogg, from, to, continuation in
                            await Self.hearLiveWords(sync, ogg, from: from, to: to, isContinuation: continuation)
                        },
                        words: { [weak self] preview in await self?.heyLifeRun.heardLiveWords(preview) },
                        onEmptyRehear: { ask, since in await thread.rehearFoundNoSpeech(ask: ask, since: since) })
                },
                requestEnd: { lines in
                    guard let reply = try? await api.readHeyLifeRequestEnd(lines: lines) else { return nil }
                    switch reply.intent {
                    case .cancelled: return .cancelled
                    case .noRequest: return .noRequest
                    case .request, nil: return reply.last.map { .request(last: $0) }
                    case .unknown: return nil
                    }
                },
                verifiedWords: {
                    await words.verifiedWords(ask: $0, through: $1, speechEnd: $2, within: $3, onSkip: $4, verify: $5)
                },
                speculativeVerifiedWords: {
                    await words.speculativeVerifiedWords(
                        ask: $0, through: $1, speechEnd: $2, within: $3, onSkip: $4, verify: $5)
                },
                verdict: { await Self.voiceCheck(sync, $0, from: $1, to: $2, isContinuation: $3) },
                heardLevel: { thread.heardLevel($0, at: $1) },
                heardWords: {
                    thread.heardWords($0.words, start: $0.audioStart, end: $0.audioEnd, ask: $0.ask)
                },
                speechEnded: { wakeStart, end, request in
                    thread.speechEnded(wakeStart: wakeStart, at: end, request: request)
                    sync.speechEnded(
                        source: CaptureStore.deviceID, wakeStart: wakeStart, at: end, isClosed: request != nil)
                },
                spokenCancelled: { thread.spokenCancelHeyLife(ask: $0) },
                dismiss: { [weak self] id, why in
                    // A false alarm leaves a button pressed during it to the recording, which releases it (`releasesPress`).
                    if why == "held", let ask = thread.heyLife.shown, ask.id == id {
                        self?.resolveButtons(liveOnly: true) { start in
                            ask.wakes.contains { SpokenAskState.Wake.isSame($0.start, start) } ? false : nil
                        }
                    }
                    thread.dismissHeyLife(ask: id, why: why)
                },
                checking: { thread.checkingHeyLife(ask: $0, $1, $2, $3) },
                send: { words, ask, speechEnd in
                    thread.sendHeyLifeWords(
                        words.text, ask: ask, speechEnd: speechEnd, audioStart: words.audioStart,
                        audioEnd: words.audioEnd, isPartlyUnconfirmed: words.isPartlyUnconfirmed) != nil
                }))
    }

    /// Re-checks phone dictation and quiet ranges on the main actor right before any wake side effect fires, closing
    /// the async handoff window between the background detector and an opening dictation.
    func isWakeSuppressed(start: Date, end: Date) async -> Bool {
        if sync.isDictating { return true }
        let span = CaptureInstant(min(start, end))..<CaptureInstant(max(start, end))
        if life.liveVoice.session.hearing.overlaps(span.dates) { return true }
        guard let library else { return false }
        do {
            return try await library.isQuiet(overlapping: span)
        } catch {
            _ = report(error)
            return true
        }
    }

    /// The paired computer's voice check of a "Hey Life" ask's audio: his words, or a reason code.
    private static func voiceCheck(
        _ sync: SyncStore, _ ogg: Data, from: Date, to: Date, isContinuation: Bool
    ) async -> HeyLifeRun.Verdict {
        guard let client = sync.client else { return .init(text: nil, why: "unpaired") }
        do {
            let verdict = try await client.heyLifeVerifiedWords(ogg, from: from, to: to, isContinuation: isContinuation)
            return .init(
                text: verdict.text, why: verdict.why, isPartlyUnconfirmed: verdict.isPartlyUnconfirmed == true)
        } catch ServerClient.ClientError.server(_, let code?, _) {
            return .init(text: nil, why: code)
        } catch is CancellationError {
            return .init(text: nil, why: nil)
        } catch {
            return .init(text: nil, why: Task.isCancelled ? nil : "request_failed")
        }
    }

    /// One hearing of a "Hey Life" ask's live words by the paired computer: `held` (it may be his dictation to the
    /// Mac) or a failed request tries again with more; Hey Life or transcription off, no speech service, or a refusal stops.
    private static func hearLiveWords(
        _ sync: SyncStore, _ ogg: Data, from: Date, to: Date, isContinuation: Bool
    ) async -> HeyLifeLiveWords.Heard {
        guard let client = sync.client else { return .held }
        do {
            let heard = try await client.heyLifeWords(ogg, from: from, to: to, isContinuation: isContinuation)
            let timed = heard.words ?? []
            return .words(heard.text, timed: timed.map { .init(text: $0.text, start: $0.start, end: $0.end) })
        } catch ServerClient.ClientError.server(status: 503, "held"?, _) {
            return .held
        } catch ServerClient.ClientError.server(status: 503, _?, _) {
            // `transcription_off`, `identity_busy`: asking again won't help this ask.
            return .stop
        } catch ServerClient.ClientError.server(let status, _, _) where ServerClient.refuses(status) {
            // A refusal (404, 413…): asking again won't help. A 5xx or a busy answer tries again with more.
            return .stop
        } catch {
            return .held
        }
    }

    /// Life's thread pushes are alerts, which never wake the app: the notification extension pings once it kept the
    /// pushed entry (`AppGroup.pingThreadCached`), and the app, running in the background on the pendant, reads the
    /// thread again while a "Hey Life" ask waits, so the ask (and its Live Activity) ends where Life's did.
    func followThreadCached() {
        let observer = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterAddObserver(
            CFNotificationCenterGetDarwinNotifyCenter(), observer,
            { _, observer, _, _, _ in
                guard let observer else { return }
                let app = Unmanaged<AppDelegate>.fromOpaque(observer).takeUnretainedValue()
                Task { @MainActor in await app.threadCached() }
            },
            AppGroup.threadCachedPing as CFString, nil, .deliverImmediately)
    }

    private func threadCached() async {
        // What the extension kept shows at once, whether or not a "Hey Life" ask waits on it.
        life.adoptNotifiedExchanges()
        guard let ask = life.thread.heyLife.shown, !Self.isSettled(ask) || ask.isHearing(at: .now) else { return }
        appEvent("hey_life.thread_cached", ["state": ask.hasEntry ? "entry" : "noEntry"])
        await life.refreshItems()
    }

    private static func isSettled(_ ask: SpokenAskState) -> Bool {
        switch ask.phase {
        case .answered, .entryEnded: true
        case .listening, .transcribing, .answering, .ended: false
        }
    }

    /// Starts noting where the phone is, at launch in the foreground or a background relaunch. Fixes and visits go
}
