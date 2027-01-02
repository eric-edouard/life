import AVFAudio
import CaptureTypes
import FieldDictation
import Foundation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import ServerAPI
import Timeline

/// Hey Life's setup as it goes: his voice read aloud, heard back, kept by his computer, then "Hey Life" said once for
/// real. `HeyLifeSetup` says what is missing; this does it. A sample stays in memory and goes when he leaves.
@Observable final class HeyLifeFlow {
    /// What it reads and writes: the phone's own stores.
    struct Stores {
        let sync: SyncStore
        let pendant: CaptureStore
        let life: LifeStore
        let playback: PlaybackStore
        let onboarding: OnboardingStore
    }

    enum Stage: Equatable {
        case checking
        /// Nothing under way: `HeyLifeSetup.next` says what the page shows.
        case standing
        case ask, micOff, opening, reading(since: Date), closing, tooShort, listenBack(Data), saving(Data)
        case notSaved(Data, isBusy: Bool)
        case practiceSaved
        /// Life knows his voice, and there is no pendant to try it with.
        case known
        case trying, heard, notHeard
        /// Heard for real; `isHim` once his computer's own count says it was him.
        case ready(isHim: Bool)
        case notSure, cannotAnswer
        /// His computer didn't answer; its own reason, when it gave one.
        case noAnswer(String?)
        /// Voice setup can't be done from here, and why.
        case refused(String)
        /// One side is proven too old for it, and which.
        case needsUpdate(String)

        /// The stage's name in usage reports; nil has none.
        fileprivate var reportName: String? {
            switch self {
            case .checking: "checking"
            case .ask: "prompt"
            case .opening: "starting"
            case .reading: "recording"
            case .closing: "stopping"
            case .listenBack: "review"
            case .saving: "saving"
            case .practiceSaved: "practice_saved"
            case .micOff: "mic_denied"
            case .noAnswer, .refused, .needsUpdate: "failed"
            case .known, .ready: "ready"
            case .standing, .tooShort, .notSaved, .trying, .heard, .notHeard, .notSure, .cannotAnswer: nil
            }
        }
    }

    /// A few lines aloud so Life knows him, or "Hey Life" three times for future training.
    enum Sample { case voice, practice }

    private(set) var stage: Stage
    private(set) var sample = Sample.voice
    /// What just went wrong, on the page he can try again from.
    private(set) var note: String?
    private(set) var isUsingPendant = false
    private(set) var readiness: HeyLifeReadiness?
    private(set) var voice: OwnerVoiceStatus?
    /// Clips that may be him, to say yes or no to.
    private(set) var clips: [OwnerVoiceCandidate] = []
    private(set) var isLookingForClips = false
    private(set) var canPractice = false
    /// The pendant went out of reach while he tries it.
    private(set) var isPendantAway = false
    private(set) var preflight: VoicePreflight?
    /// What the microphone hears, read each frame, so a sample never redraws the page.
    @ObservationIgnored private(set) var trace = SoundTrace()
    @ObservationIgnored private(set) var playbackID = UUID().uuidString

    let stores: Stores
    private let server: String
    @ObservationIgnored private var client: ServerClient?
    /// What he opened the page for, taken once: a sample or the practice, his voice already known.
    @ObservationIgnored private var begins: Sample?
    @ObservationIgnored private var reports = PhoneReport.Screen()
    @ObservationIgnored private var exercise: PendantExercise?
    @ObservationIgnored private var sampleEnd: Date?
    @ObservationIgnored private var capture: DictationCapture?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var looking: Task<Void, Never>?
    @ObservationIgnored private var warming: Task<Void, Never>?
    @ObservationIgnored private var sampling: Task<Void, Never>?
    @ObservationIgnored private var preview: Task<Void, Never>?
    #if DEBUG
        /// Made-up facts for a preview or a screenshot: nothing is read, recorded or saved.
        @ObservationIgnored private var posed: HeyLifeSetup?
    #endif

    /// `isUntaught`: setup already said Life doesn't know him, so its page opens on the reading at once.
    init(_ stores: Stores, server: String, isUntaught: Bool = false, begins: Sample? = nil) {
        self.stores = stores
        self.server = server
        self.begins = begins
        stage = isUntaught ? .ask : .checking
    }

    #if DEBUG
        init(_ stores: Stores, pose: HeyLifePose) {
            self.stores = stores
            server = "demo"
            begins = nil
            stage = pose.stage
            (sample, voice, clips) = (pose.sample, pose.voice, pose.clips)
            (isUsingPendant, isPendantAway, canPractice) = (pose.setup.hasPendant, pose.setup.isPendantAway, true)
            posed = pose.setup
            work = Task { [weak self] in
                for next in pose.reel {
                    do { try await Task.sleep(for: .seconds(2.5)) } catch { return }
                    self?.go(next)
                }
            }
        }
    #endif

    private var isPosed: Bool {
        #if DEBUG
            return posed != nil
        #else
            return false
        #endif
    }

    /// Where Hey Life stands now, from the stores and what this page read.
    var setup: HeyLifeSetup {
        #if DEBUG
            if let posed { return posed }
        #endif
        let facts = CaptureFacts(stores.pendant)
        return HeyLifeSetup(
            sync: stores.sync, capture: stores.pendant, life: stores.life, readiness: readiness,
            isPendantAway: facts.isAway(facts.reading(at: .now)))
    }

    var hasPendant: Bool { setup.hasPendant }
    /// His computer already knows his voice, whatever became of the sample under way.
    var isKnown: Bool { setup.voice == .known }
    var canRecord: Bool { voice?.canRecord != false }
    var hasClips: Bool { clips.count >= OwnerVoiceCandidate.minimumToOffer }
    var isPlaying: Bool { stores.playback.playingID == playbackID }
    /// Saving his voice with a pendant turns Hey Life on, and the page says so before he does.
    var turnsOnWithSave: Bool { sample == .voice && hasPendant && setup.isOn != true }

    /// How the pendant stands, for what the page says while it gets ready.
    func pendantReadiness(at now: Date = .now) -> PendantVoiceReadiness {
        PendantVoiceReadiness(
            status: stores.pendant.status, paired: stores.pendant.knownPeripheral, kind: CaptureStore.pairedKind,
            preflight: preflight, now: now)
    }

    private var isPaired: Bool { stores.sync.pairedServerID == server }

    // MARK: Stages

    private func go(_ next: Stage, note: String? = nil) {
        Motion.animate(Motion.onboardingStep) { (stage, self.note) = (next, note) }
        if let name = next.reportName { report(name) }
    }

    private func report(_ name: String) {
        guard isPaired, let report = reports.voice(name, practice: sample == .practice) else { return }
        stores.onboarding.reporter.send(report)
    }

    /// One thing at a time: what was under way stops.
    private func run(_ job: @escaping @MainActor () async -> Void) {
        work?.cancel()
        work = Task { await job() }
    }

    // MARK: What his computer knows

    /// The page opened, or he asked again.
    func open() {
        guard !isPosed else { return }
        report(stage == .ask ? "prompt" : "checking")
        guard isPaired, let client = stores.sync.client else {
            go(.refused("Pair this iPhone with your computer first."))
            return
        }
        self.client = client
        // Until speech becomes words, his computer has no voice service to ask.
        guard !setup.needsWords else {
            go(.standing)
            return
        }
        if stage == .ask { warmUp() }
        looking?.cancel()
        looking = Task { await look(client) }
    }

    func checkAgain() {
        discard()
        sample = .voice
        go(.checking)
        open()
    }

    private func look(_ client: ServerClient) async {
        async let counts = HeyLifeSetup.readReadiness(using: stores.life.api)
        // An answer from his computer also ends "offline", and a sign-in done since counts.
        async let settings: Void = stores.life.refreshSettings()
        async let integrations: Void = stores.life.refreshIntegrations()
        let ticket = stores.sync.voiceChecks.begin()
        do {
            let status = try await client.readOwnerVoice()
            readiness = await counts
            _ = await (settings, integrations)
            guard !Task.isCancelled, isPaired else { return }
            await take(status, ticket: ticket)
        } catch {
            guard !Task.isCancelled, isPaired, isWaitingForIt else { return }
            report("check_failed")
            go(Self.stage(after: error))
        }
    }

    /// He hasn't begun anything: what his computer says may still choose the page.
    private var isWaitingForIt: Bool { stage == .checking || stage == .ask }

    private static func stage(after error: any Error) -> Stage {
        switch error {
        case let reply as ServerClient.ClientError where reply.lacksVoiceSetup:
            .needsUpdate(OwnerVoiceStatus.olderComputerLine)
        case let reply as ServerClient.ClientError where reply.refusesVoiceSetup:
            .refused("Your computer didn’t allow voice setup from here.")
        case ServerClient.ClientError.server(401, _, _), ServerClient.ClientError.notPaired:
            .refused("Check this iPhone’s pairing with Life on your computer.")
        case ServerClient.ClientError.server, is DecodingError:
            .noAnswer("Life on your computer couldn’t check your voice. Try again in a moment.")
        default: .noAnswer(nil)
        }
    }

    private func take(_ status: OwnerVoiceStatus, ticket: Int) async {
        voice = status
        stores.sync.keepVoice(status, ticket)
        if isWaitingForIt {
            switch status.state {
            case .ready:
                let first = begins
                begins = nil
                if first == .practice {
                    practice()
                } else if first == .voice, status.canRecord {
                    addSample()
                } else if setup.next == .tryIt {
                    tryIt()
                } else {
                    go(.standing)
                }
            case .needed, .retry: if stage != .ask { ask() }
            case .busy:
                report("busy")
                go(.noAnswer("Your computer is busy. Try again in a moment."))
            case .unavailable:
                report("unavailable")
                go(.refused(status.unavailableLine))
            case .unknown: go(.needsUpdate(status.unknownLine ?? ""))
            }
        }
        guard status.state == .ready else { return }
        await stores.onboarding.permissions.refresh()
        await lookForMore()
    }

    /// Clips to say yes or no to, when Life isn't sure of him, and whether his computer takes "Hey Life" samples.
    private func lookForMore() async {
        guard let client else { return }
        if setup.next == .moreVoice {
            isLookingForClips = true
            let found = await loadOwnerVoiceCandidates(missedWakes: LiveMissedWakeTurns(api: stores.life.api)) {
                try await client.ownerVoiceCandidates(turns: $0)
            }
            isLookingForClips = false
            guard !Task.isCancelled else { return }
            clips = found
        }
        do {
            let seeds = try await client.readWakeSeeds()
            canPractice = seeds.state == .needed || seeds.state == .ready
        } catch { canPractice = false }
    }

    /// The clips he is asked about, and what his answers changed.
    func clipsToReview() -> OwnerVoiceClipsPresentation? {
        guard let client else { return nil }
        return OwnerVoiceClipsPresentation(
            clips: clips, initialExemplars: voice?.exemplars ?? 0,
            confirm: { clip in
                try await client.confirmOwnerVoice(
                    jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
            },
            readStatus: { try await client.readOwnerVoice() },
            onFinished: { [weak self] _ in self?.checkAgain() })
    }

    // MARK: Reading aloud

    private func ask(_ note: String? = nil) {
        go(.ask, note: note)
        warmUp()
    }

    func addSample() {
        discard()
        sample = .voice
        ask()
    }

    func practice() {
        discard()
        sample = .practice
        ask()
    }

    /// Through the pendant when he wears one, else this iPhone's microphone.
    func start() {
        guard !isPosed else { return }
        if hasPendant { usePendant() } else { usePhone() }
    }

    func startOver() { if isUsingPendant { usePendant() } else { usePhone() } }

    /// Back to where Hey Life stands, whatever was under way.
    func stand() {
        switch stage {
        case .ask, .opening, .reading, .closing, .tooShort, .listenBack, .notSaved:
            report(sample == .practice ? "skipped" : "cancelled")
        default: break
        }
        discard()
        sample = .voice
        go(.standing)
        if !isPosed, clips.isEmpty, setup.next == .moreVoice {
            looking?.cancel()
            looking = Task { await lookForMore() }
        }
    }

    /// A normal sync while he reads the page, so the pendant is ready sooner. Never opens a recording.
    private func warmUp() {
        let pendant = stores.pendant
        guard stores.sync.library != nil,
            let request = VoicePreflight(
                status: pendant.status, paired: pendant.knownPeripheral, kind: CaptureStore.pairedKind, now: .now)
        else { return }
        warming = Task {
            guard !Task.isCancelled,
                request.matches(
                    pendant.status, paired: pendant.knownPeripheral, kind: CaptureStore.pairedKind, now: .now)
            else { return }
            preflight = request
            if case .ready = pendant.status.connection { await pendant.syncNow() }
        }
    }

    private func usePendant() {
        let request = preflight
        discard()
        // The sync begun while he read the page still counts.
        (preflight, isUsingPendant) = (request, true)
        go(.opening)
        run { [weak self] in
            while let self, !Task.isCancelled {
                do {
                    let run = try await PendantExercise.begin(
                        self.stores.pendant, sync: self.stores.sync, preflight: self.preflight)
                    try Task.checkCancellation()
                    self.exercise = run
                    try await self.follow(from: run.start)
                    return
                } catch {
                    guard !Task.isCancelled else { return }
                    // Older recordings still on their way are no failure: it starts by itself after them.
                    if self.isPendantComing {
                        do { try await Task.sleep(for: .seconds(1)) } catch { return }
                        continue
                    }
                    self.pendantFailed()
                    return
                }
            }
        }
    }

    private var isPendantComing: Bool {
        switch pendantReadiness() {
        case .syncing, .checking: true
        case .ready, .paused, .idle, .waiting: false
        }
    }

    private func pendantFailed() {
        report("pendant_failed")
        discard()
        ask("Couldn’t get a clear sample. Check that your pendant is recording, or use your iPhone.")
    }

    /// The recording runs until the lines are read, then stops by itself.
    private func follow(from start: Date) async throws {
        go(.reading(since: start))
        let length = sample == .practice ? WakeCue.duration : VoiceSampleLength.most
        try await Task.sleep(for: .seconds(max(0, length - Date.now.timeIntervalSince(start))))
        try Task.checkCancellation()
        stop()
    }

    func usePhone() {
        guard !isPosed else { return }
        discard()
        go(.opening)
        // The recording holds these: weak, so a page that went away isn't kept by its microphone.
        let atLimit: @MainActor @Sendable () -> Void = { [weak self] in self?.stop() }
        let ended: @MainActor @Sendable () -> Void = { [weak self] in self?.interrupted() }
        run { [weak self] in
            guard let self else { return }
            do {
                let run = try await DictationCapture.begin(
                    sync: self.stores.sync, encoding: .oggOpus, journalURL: nil,
                    capMillis: Int64(VoiceSampleLength.most * 1000), preflight: nil, atLimit: atLimit, ended: ended)
                guard !Task.isCancelled else {
                    await Self.drop(run)
                    return
                }
                self.capture = run
                let start = Date.now
                self.hear(run, from: start)
                if self.sample == .practice {
                    try await self.follow(from: start)
                } else {
                    self.go(.reading(since: start))
                }
            } catch DictationCapture.Failure.denied {
                if !Task.isCancelled { self.go(.micOff) }
            } catch {
                if !Task.isCancelled { self.interrupted() }
            }
        }
    }

    private func hear(_ run: DictationCapture, from start: Date) {
        trace = SoundTrace()
        sampling = Task { [weak self] in
            var last = 0.0
            while !Task.isCancelled {
                last = Dictation.bar(run.level(), after: last)
                self?.trace.hear(last, at: Date.now.timeIntervalSince(start))
                do { try await Task.sleep(for: Dictation.sampleEvery) } catch { return }
            }
        }
    }

    /// He read it all, or the time is up.
    func stop() {
        sampling?.cancel()
        if let exercise {
            let end =
                sample == .practice ? min(Date.now, exercise.start.addingTimeInterval(WakeCue.duration)) : Date.now
            sampleEnd = end
            go(.closing)
            run { [weak self] in
                guard let self else { return }
                do {
                    let heard = try await exercise.finish(self.stores.pendant, sync: self.stores.sync, end: end)
                    try Task.checkCancellation()
                    self.go(.listenBack(heard))
                } catch {
                    if !Task.isCancelled { self.pendantFailed() }
                }
            }
            return
        }
        guard let run = capture else { return }
        capture = nil
        go(.closing)
        self.run { [weak self] in
            let heard: Data?
            do { heard = try await run.finish() } catch { heard = nil }
            guard !Task.isCancelled else { return }
            guard let heard, !heard.isEmpty, heard.count <= 1_048_576 else {
                self?.interrupted()
                return
            }
            self?.go(.listenBack(heard))
        }
    }

    // MARK: Hearing it back, and keeping it

    func playOrStop(_ sample: Data) {
        guard !isPlaying else {
            stopPlayback()
            return
        }
        let id = playbackID
        preview = Task {
            let started = await stores.playback.playVoiceSample(sample, id: id)
            if !started, !Task.isCancelled { note = "Couldn’t play it. Try reading again." }
        }
    }

    private func stopPlayback() {
        preview?.cancel()
        preview = nil
        if isPlaying { stores.playback.stop() }
    }

    /// His "Only me": only then does the sample go, to his own computer. Sent again after a lost reply, his voice counts
    /// once; a practice sample may be kept twice, which costs nothing.
    func save(_ heard: Data) {
        guard !isPosed, let client, isPaired else { return }
        stopPlayback()
        let turnsOn = turnsOnWithSave
        go(.saving(heard))
        run { [weak self] in
            guard let self else { return }
            do {
                if self.isUsingPendant, try await !self.mayUsePendantSample() {
                    if !Task.isCancelled { self.pendantFailed() }
                    return
                }
                if self.sample == .practice {
                    let status = try await client.saveWakeSeed(heard)
                    if !Task.isCancelled { self.practiced(status) }
                } else {
                    let status = try await client.saveOwnerVoice(heard)
                    guard !Task.isCancelled, self.isPaired else { return }
                    await self.saved(status, heard, turnsOn: turnsOn)
                }
            } catch {
                guard !Task.isCancelled else { return }
                self.report("save_failed")
                self.go(.notSaved(heard, isBusy: false))
            }
        }
    }

    /// Still the same pendant, and nothing he asked to keep out was said meanwhile.
    private func mayUsePendantSample() async throws -> Bool {
        guard let exercise, let sampleEnd, sampleEnd > exercise.start else { return false }
        return try await exercise.allowed(
            stores.pendant, sync: stores.sync, range: CaptureInstant(exercise.start)..<CaptureInstant(sampleEnd))
    }

    private func saved(_ status: OwnerVoiceStatus, _ heard: Data, turnsOn: Bool) async {
        // One more sample turned down leaves a known voice known.
        if status.state == .ready || !isKnown { voice = status }
        stores.sync.keepVoice(status, stores.sync.voiceChecks.begin())
        switch status.state {
        case .ready:
            report("profile_saved")
            let failure = turnsOn ? await turnOn() : nil
            // First setup ticks this step from his computer's own list.
            if !turnsOn { await stores.life.refreshSettings() }
            guard !Task.isCancelled, isPaired else { return }
            if !hasPendant {
                go(.known)
            } else if failure != nil || setup.isOn == false {
                go(.standing, note: failure)
            } else {
                tryIt()
            }
        case .needed, .retry:
            report("retry")
            discard()
            go(.tooShort)
        case .busy:
            report("busy")
            go(.notSaved(heard, isBusy: true))
        case .unavailable:
            report("unavailable")
            go(.refused(status.unavailableLine))
        case .unknown: go(.needsUpdate(status.unknownLine ?? ""))
        }
    }

    /// Nil when it is on, else why not.
    private func turnOn() async -> String? {
        report("enabling")
        let failure = await stores.life.enableHeyLife()
        guard !Task.isCancelled, isPaired else { return failure }
        report(failure == nil ? "enabled" : "enable_failed")
        if failure == nil { stores.sync.run() }
        return failure
    }

    private func practiced(_ status: WakeSeedStatus) {
        switch status.state {
        case .ready:
            canPractice = true
            go(.practiceSaved)
        case .needed, .retry:
            report("retry")
            discard()
            ask("Try again in a quiet place. Say “Hey Life” once at each prompt.")
        case .unavailable:
            report("unavailable")
            canPractice = false
            stand()
        case .unknown: go(.needsUpdate("Update Life on this device to teach “Hey Life”."))
        }
    }

    // MARK: Trying it

    /// How long the page listens before it says so, and how long it follows his computer's count afterwards.
    private static let listens: TimeInterval = 20
    private static let looksAfter = 36

    /// "Hey Life" for real, as this iPhone hears it from the pendant. Whether the voice was his is his computer's to
    /// say, a minute or more later: nobody waits for it, and the page says "It's you" only once it did.
    func tryIt() {
        guard !isPosed else { return }
        discard()
        sample = .voice
        isPendantAway = setup.isPendantAway
        go(.trying)
        run { [weak self] in
            guard let self else { return }
            async let counted = HeyLifeSetup.readReadiness(using: self.stores.life.api)
            guard await self.hearsWake(since: LiveWakeConfirmation(enteredReadyAt: .now)) else {
                if !Task.isCancelled { self.go(.notHeard) }
                return
            }
            self.go(.heard)
            do { try await Task.sleep(for: .seconds(1.3)) } catch { return }
            guard !self.setup.isAISignedOut else {
                self.go(.cannotAnswer)
                return
            }
            self.go(.ready(isHim: false))
            await self.stores.onboarding.permissions.refresh()
            await self.followCount(from: await counted)
        }
    }

    /// False once it listened long enough. Time out of reach, or before the switch reached this iPhone, isn't counted.
    private func hearsWake(since entered: LiveWakeConfirmation) async -> Bool {
        let tick: TimeInterval = 0.25
        var (left, untilOn) = (Self.listens, Self.listens)
        while left > 0 {
            do { try await Task.sleep(for: .seconds(tick)) } catch { return false }
            if entered.hasHeardWake(lastWakeAt: stores.sync.lastWakeHeardAt) { return true }
            let isAway = setup.isPendantAway
            if isAway != isPendantAway { Motion.animate(Motion.onboardingStep) { isPendantAway = isAway } }
            if isAway { continue }
            if stores.sync.feed.switches?.heyLife != true, untilOn > 0 { untilOn -= tick } else { left -= tick }
        }
        return false
    }

    private func followCount(from before: HeyLifeReadiness?) async {
        for _ in 0..<Self.looksAfter where before != nil {
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            let now = await HeyLifeSetup.readReadiness(using: stores.life.api)
            guard !Task.isCancelled else { return }
            if let now { readiness = now }
            if let check = HeyLifeVoiceCheck(before: before, now: now) {
                go(check == .himself ? .ready(isHim: true) : .notSure)
                return
            }
        }
    }

    // MARK: Leaving

    /// iPhone Settings, a call or another app: a recording can't go on without him.
    func leftFront(isBackground: Bool) {
        guard isBackground || isUsingPendant else { return }
        stopPlayback()
        switch stage {
        case .opening, .reading, .closing: interrupted()
        default: break
        }
    }

    func cameBack() {
        guard !isPosed else { return }
        if stage == .micOff, AVAudioApplication.shared.recordPermission == .granted { ask() }
        Task { await stores.onboarding.permissions.refresh() }
        readSignIn()
    }

    /// He may have signed in again, in the sheet over this page or at his computer.
    func readSignIn() {
        guard !isPosed, setup.isAISignedOut else { return }
        Task {
            await stores.life.refreshIntegrations()
            if stage == .cannotAnswer, !setup.isAISignedOut { go(.ready(isHim: false)) }
        }
    }

    func close() {
        looking?.cancel()
        discard()
        // Back on the page, it starts from what his computer knows.
        if !isPosed { stage = .checking }
    }

    private func interrupted() {
        report("interrupted")
        discard()
        ask("Recording stopped unexpectedly. Find a quiet spot and try again.")
    }

    /// The microphone closes, and the sample is forgotten.
    private func discard() {
        guard !isPosed else { return }
        stopPlayback()
        for task in [work, warming, sampling] { task?.cancel() }
        (work, warming, sampling, preflight) = (nil, nil, nil, nil)
        (exercise, sampleEnd, isUsingPendant) = (nil, nil, false)
        playbackID = UUID().uuidString
        if let run = capture {
            capture = nil
            Task { await Self.drop(run) }
        }
    }

    private static func drop(_ run: DictationCapture) async {
        do { _ = try await run.finish() } catch { /* he left this sample: a failed close changes nothing shown */  }
    }
}

/// The turns his computer turned down for their voice, to ask him about.
struct LiveMissedWakeTurns: MissedWakeTurnsSource {
    let api: any HeyLifeReadAPI

    func readMissedWakeTurns() async throws -> [OwnerVoiceTurnInput] {
        try await api.readHeyLifeReadiness().missedWakeTurns.map {
            OwnerVoiceTurnInput(jobId: $0.jobId, turnIndex: $0.turnIndex)
        }
    }
}

#if DEBUG
    /// One state of the page over made-up facts.
    struct HeyLifePose {
        var stage = HeyLifeFlow.Stage.standing
        var sample = HeyLifeFlow.Sample.voice
        var setup = HeyLifeSetup.preview()
        var voice: OwnerVoiceStatus? = OwnerVoiceStatus(state: .ready, exemplars: 4)
        var clips: [OwnerVoiceCandidate] = []
        /// Shown one after the other, to watch how each turns into the next.
        var reel: [HeyLifeFlow.Stage] = []
    }

    extension HeyLifeSetup {
        /// Made-up facts: a pendant worn, Hey Life on and working this week.
        static func preview(_ voice: Voice? = .known, verified: Int = 18, refused: Int = 1) -> Self {
            Self(
                voice: voice, hasPendant: true, isOn: true,
                readiness: HeyLifeReadiness(
                    observedAt: Date(timeIntervalSince1970: 1_797_862_620), missedWakeTurns: [],
                    wakes: .init(verified: verified, refusedForVoice: refused, windowDays: 7),
                    provider: .init(lastAnswerAt: nil, lastFailureAt: nil), voiceServerReachable: true))
        }
    }
#endif
