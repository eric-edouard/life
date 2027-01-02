import CaptureTypes
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import PendantProtocol
import ServerAPI
import SwiftUI

/// Hey Life, whole: where it stands, and the step still missing. The same page is a page of first setup, and opens from
/// the Pendant screen and Settings.
struct HeyLifePage: View {
    /// First setup's way on. Nil elsewhere: there the page is closed instead.
    var leave: ((DayLeave) -> Void)?
    /// Setup's list already said Life doesn't know his voice: it opens on the reading.
    var isUntaught = false
    /// He asked for another sample, or to practice: it opens there, his voice already known.
    var begins: HeyLifeFlow.Sample?
    #if DEBUG
        var pose: HeyLifePose?
    #endif
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var pendant
    @Environment(LifeStore.self) private var life
    @Environment(PlaybackStore.self) private var playback
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        if leave == nil {
            page.modifier(StandsAlone())
        } else {
            page
        }
    }

    @ViewBuilder private var page: some View {
        let stores = HeyLifeFlow.Stores(
            sync: sync, pendant: pendant, life: life, playback: playback, onboarding: onboarding)
        #if DEBUG
            if let pose {
                HeyLifeStages(flow: HeyLifeFlow(stores, pose: pose), leave: leave)
            } else {
                live(stores)
            }
        #else
            live(stores)
        #endif
    }

    @ViewBuilder private func live(_ stores: HeyLifeFlow.Stores) -> some View {
        if let server = sync.pairedServerID {
            HeyLifeStages(
                flow: HeyLifeFlow(stores, server: server, isUntaught: isUntaught, begins: begins),
                leave: leave
            )
            // Another computer has another voice.
            .id(server)
        } else {
            // Life's own half of the pairing can be there without the voice's: the code makes both again.
            DayPage(title: "Hey Life", lead: "This iPhone needs to pair with your computer again for this.") {
                LinkPicture(state: .apart)
            } foot: {
                let pairID = zoomID(zoomScope, "pair")
                DayButton(title: "Pair again") {
                    // First setup has no tab to push a page on: there it comes as a sheet.
                    if leave == nil {
                        door.openSettings(.phone(.pair), zoom: .from(pairID))
                    } else {
                        door.open(.settings(.phone(.pair)), zoom: .from(pairID))
                    }
                }
                .pageZoomSource(pairID)
                if let leave { DayQuiet(title: "Go on with my phone") { leave(.later) } }
            }
        }
    }
}

/// Outside first setup, the page brings its own ground and comes in as its parts do there.
private struct StandsAlone: ViewModifier {
    @State private var isIn = false

    func body(content: Content) -> some View {
        content
            .environment(\.dayPresence, DayPresence(isShown: isIn))
            .padding(.bottom, Metrics.Spacing.l)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg.ignoresSafeArea())
            // The page's own words name it.
            .navigationTitle("Hey Life")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(removing: .title)
            .onAppear { isIn = true }
    }
}

/// What the page shows now: a stage under way, or the missing step.
private enum HeyLifeShown: Equatable {
    case stage(HeyLifeFlow.Stage), step(HeyLifeSetup.Step), away

    /// States with one picture change in place; another picture leaves before the next arrives.
    enum Picture: Hashable { case ring, lines, prompts, words, settings, computer, pendant, answer }

    func picture(_ sample: HeyLifeFlow.Sample) -> Picture {
        switch self {
        case .stage(.reading): sample == .practice ? .prompts : .lines
        case .stage(.micOff): .settings
        case .stage(.noAnswer), .step(.computerAway): .computer
        case .stage(.cannotAnswer), .step(.aiSignedOut): .answer
        case .step(.words): .words
        case .away, .step(.pendantAway), .step(.needsPendant): .pendant
        case .stage, .step: .ring
        }
    }
}

private struct HeyLifeStages: View {
    let leave: ((DayLeave) -> Void)?
    /// Made once for this visit: what goes in later is not taken again.
    @State private var flow: HeyLifeFlow
    @State private var zoomScope = UUID()
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @Environment(\.dynamicTypeSize) private var typeSize

    init(flow: HeyLifeFlow, leave: ((DayLeave) -> Void)?) {
        _flow = State(initialValue: flow)
        self.leave = leave
    }

    private var isWalk: Bool { leave != nil }
    private var kind: DeviceKind { CaptureStore.pairedKind }

    private var shown: HeyLifeShown {
        switch flow.stage {
        case .trying where flow.isPendantAway: return .away
        case .standing:
            let next = flow.setup.next
            // First setup ends at a known voice where there is nothing more to do or to say.
            let isDone =
                flow.isKnown && flow.note == nil && [.needsPendant, .unread].contains(next)
            return isWalk && isDone ? .stage(.known) : .step(next)
        default: return .stage(flow.stage)
        }
    }

    var body: some View {
        let shown = shown
        DaySwap(id: shown.picture(flow.sample), value: shown) { page($0) }
            .onAppear { flow.open() }
            .onDisappear { flow.close() }
            // Speech became words at the computer: the voice is next.
            .onChange(of: flow.setup.needsWords) { _, isNeeded in if !isNeeded { flow.checkAgain() } }
            .onChange(of: scene) { _, now in
                if now == .active { flow.cameBack() } else { flow.leftFront(isBackground: now == .background) }
            }
            // A sheet over the page closed, its sign-in perhaps done.
            .onChange(of: door.shown.count) { was, now in if now < was { flow.readSignIn() } }
            .haptic(.success, trigger: shown) { _, now in isWon(now) }
            .onChange(of: isWon(shown)) { _, won in if won { onboarding.reporter.clearUiFailure("hey_life") } }
            .onChange(of: shown) { _, now in
                if case .stage(.ready) = now { onboarding.reporter.clearUiFailure("hey_life") }
            }
    }

    private func isWon(_ shown: HeyLifeShown) -> Bool {
        switch shown {
        case .stage(.heard), .stage(.practiceSaved): true
        // First setup marks a known voice itself.
        case .stage(.known): !isWalk
        default: false
        }
    }

    @ViewBuilder private func page(_ shown: HeyLifeShown) -> some View {
        switch shown {
        case .step(.words):
            ComputerMomentPage(
                words: .speech, step: "transcription", isLit: false,
                leave: { _ in flow.checkAgain() }, picture: { _ in LaptopPicture().frame(maxWidth: finishLaptop) })
        case .stage(.reading(let start)):
            if flow.sample == .practice { prompts(from: start) } else { lines(from: start) }
        default:
            let said = words(shown)
            let isDim = shown == .step(.off) || shown == .step(.needsPendant)
            DayPage(title: said.title, lead: said.lead, isDim: isDim, isSteady: true) {
                picture(shown)
            } middle: {
                Group { middle(shown) }.appears(Motion.words, reduced: Motion.replaces)
            } foot: {
                // The buttons that leave are gone before others stand in their place.
                Group { foot(shown) }.appears(Motion.words, reduced: Motion.replaces)
            }
        }
    }

    private var finishLaptop: CGFloat { Metrics.Settings.finishLaptop }

    // MARK: Pictures

    @ViewBuilder private func picture(_ shown: HeyLifeShown) -> some View {
        switch shown.picture(flow.sample) {
        case .settings: PhoneSettingsPicture(before: "Notifications", change: "Microphone", after: "Location")
        case .computer: LaptopPicture(screen: .dark).frame(maxWidth: finishLaptop)
        case .pendant: WornPendantPicture(light: 0, isSquare: flow.hasPendant && kind == .limitless)
        case .answer: AnswerPicture(isAnswered: false)
        case .ring, .lines, .prompts, .words: ring(shown)
        }
    }

    private func ring(_ shown: HeyLifeShown) -> HeyLifeRing {
        let all = HeyLifeRing.rays
        let ear: HeyLifeRing.Key = flow.hasPendant ? .pendant(kind, isOff: false) : .mic
        let samples = min(flow.voice?.samples ?? 0, all)
        switch shown {
        case .stage(.ask):
            return HeyLifeRing(
                lit: samples, key: .mic, label: flow.sample == .practice ? "Start" : "Start reading", act: flow.start)
        case .stage(.checking), .stage(.opening):
            return HeyLifeRing(lit: samples, key: .busy, label: "One moment")
        case .stage(.closing): return HeyLifeRing(lit: all, key: .busy, label: "Finishing")
        case .stage(.saving): return HeyLifeRing(lit: all, key: .busy, label: "Saving your voice")
        case .stage(.tooShort): return HeyLifeRing(lit: samples, key: ear, label: "Your voice")
        case .stage(.listenBack(let sample)):
            return HeyLifeRing(
                lit: all, key: flow.isPlaying ? .stop : .play, label: flow.isPlaying ? "Stop" : "Play what Life heard",
                isTalking: flow.isPlaying, act: { flow.playOrStop(sample) })
        case .stage(.notSaved): return HeyLifeRing(key: .alert, label: "Not saved")
        case .stage(.refused), .stage(.needsUpdate):
            return HeyLifeRing(lit: samples, key: .alert, label: "Not available")
        case .stage(.trying): return HeyLifeRing(lit: all, key: ear, label: "Your pendant, listening")
        case .stage(.heard): return HeyLifeRing(lit: all, key: ear, label: "Heard", isTalking: true)
        case .stage(.notSure): return HeyLifeRing(lit: 10, key: ear, label: "Voice not recognized")
        case .stage(.known), .stage(.ready), .stage(.practiceSaved):
            return HeyLifeRing(lit: all, key: .tick, label: "Ready", isGood: true)
        case .step(.voice):
            return HeyLifeRing(
                key: flow.hasPendant ? .pendant(kind, isOff: true) : .mic, label: "Waiting for your voice")
        case .step(.unread): return HeyLifeRing(key: ear, label: "Hey Life, unknown right now")
        case .step(.moreVoice): return HeyLifeRing(lit: 10, key: ear, label: "Needs more of your voice")
        case .step(.off):
            return HeyLifeRing(lit: all, key: .pendant(kind, isOff: true), label: "Hey Life is off")
        default: return HeyLifeRing(lit: all, key: ear, label: "Hey Life")
        }
    }

    // MARK: Words

    private func words(_ shown: HeyLifeShown) -> (title: String, lead: String) {
        switch shown {
        case .away, .step(.pendantAway):
            return ("Your pendant is out of reach", "Bring it close. Life carries on by itself.")
        case .step(let step): return words(step)
        case .stage(let stage): return words(stage)
        }
    }

    private func words(_ step: HeyLifeSetup.Step) -> (title: String, lead: String) {
        switch step {
        case .computerAway: noAnswer
        case .needsPendant:
            (
                "Hey Life needs a pendant",
                "It’s the pendant that listens. On this iPhone, hold the mic to talk."
            )
        case .aiSignedOut: signedOut
        case .off: ("Hey Life", flow.note ?? step.line)
        case .moreVoice: ("Hey Life", "Sometimes it isn’t sure it’s you. A little more of your voice helps.")
        case .unread: ("Hey Life", flow.note ?? "Your computer didn’t say how it stands.")
        case .words, .voice, .pendantAway, .tryIt, .ready: ("Hey Life", step.line)
        }
    }

    private var noAnswer: (title: String, lead: String) {
        (
            "No answer",
            "Your computer may be asleep or offline. Your voice is kept there, so this has to wait."
        )
    }

    private var signedOut: (title: String, lead: String) {
        let lead = onboarding.memoryAI.map { "\($0) signed you out." } ?? "Check your AI account in Settings."
        return ("Life hears you, but can’t answer", lead)
    }

    private var teach: String { (flow.voice?.samples ?? 0) > 0 ? "Add another sample" : "Teach Life your voice" }

    private func words(_ stage: HeyLifeFlow.Stage) -> (title: String, lead: String) {
        let isPractice = flow.sample == .practice
        switch stage {
        case .checking, .standing: return ("Hey Life", "")
        case .ask where isPractice:
            return (
                "Practice “Hey Life”",
                flow.note ?? "Say it three times, when Life asks. Your computer keeps it for future training."
            )
        case .ask:
            return (
                teach,
                flow.note
                    ?? (flow.hasPendant
                        ? "Read a few lines aloud. Then “Hey Life” answers only you."
                        : "Read a few lines aloud, so Life knows which words are yours.")
            )
        case .opening: return opening
        case .reading: return ("", "")
        case .closing:
            return ("One moment", flow.isUsingPendant ? "Your pendant is sending what it heard." : "Almost done.")
        case .micOff: return ("Turn on the microphone", "Life can’t hear you without it.")
        case .tooShort:
            return ("A little longer", "Life heard too little to be sure. Read to the end, somewhere quiet.")
        case .listenBack:
            return ("Only you in there?", flow.note ?? "Listen once. Someone else’s voice would confuse Life.")
        case .saving: return (isPractice ? "Saving it" : "Learning your voice", "It stays on your computer.")
        case .notSaved(_, let isBusy):
            return (
                isPractice ? "It wasn’t saved" : "Your voice wasn’t saved",
                (isBusy ? "Your computer is busy. " : "")
                    + "What you \(isPractice ? "said" : "read") is still on this iPhone."
            )
        case .practiceSaved: return ("Saved", "Your computer keeps it for future training.")
        case .known: return ("Life knows your voice", "It can tell your words from everyone else’s.")
        case .trying where isPendantPaused:
            return ("Your pendant is paused", "Resume recording on it, then say “Hey Life”.")
        case .trying: return ("Now say “Hey Life”", "Out loud, the way you’d call a friend.")
        case .heard: return ("“Hey Life”", "Your pendant heard you.")
        case .notHeard: return ("Life didn’t hear it", "Wear the pendant on your chest, outside your coat.")
        case .ready(let isHim):
            return (
                isHim ? "It’s you. Hey Life is ready" : "Hey Life is ready",
                "Ask out loud, anywhere. Life ignores other voices."
            )
        case .notSure: return ("Life wasn’t sure it’s you", "One more sample helps.")
        case .cannotAnswer: return signedOut
        case .noAnswer(let why): return (noAnswer.title, why ?? noAnswer.lead)
        case .refused(let why): return ("Not from here yet", why)
        case .needsUpdate(let why): return ("Update Life first", why)
        }
    }

    private var isPendantPaused: Bool { flow.pendantReadiness() == .paused }

    /// The microphone opens at once; a pendant may have older recordings to send first.
    private var opening: (title: String, lead: String) {
        guard flow.isUsingPendant else { return (teach, "Opening the microphone") }
        let readiness = flow.pendantReadiness()
        switch readiness {
        case .syncing:
            let done = readiness.startingProgress.map { ", \(Int($0 * 100))% so far" } ?? ""
            return (
                "Your pendant is catching up",
                "It’s sending older recordings first\(done). Your iPhone can listen instead."
            )
        case .paused:
            return ("Your pendant is paused", "Resume recording on it, or let your iPhone listen instead.")
        case .waiting:
            return ("Waiting for your pendant", "Bring it close, or let your iPhone listen instead.")
        case .ready, .checking, .idle: return ("One moment", "Your pendant is getting ready.")
        }
    }

    // MARK: Between the words and the button

    @ViewBuilder private func middle(_ shown: HeyLifeShown) -> some View {
        switch shown {
        // Its room is there before and after, so the picture stays where it is.
        case .stage(.closing), .stage(.listenBack), .stage(.saving):
            HeyLifeNote(text: beforeSaving).modifier(Kept(isShown: isListeningBack(shown)))
        case .stage(.ready): notifications
        case .step(.voice), .step(.needsPendant), .step(.computerAway), .step(.words): EmptyView()
        case .step:
            VStack(spacing: Metrics.Spacing.l) {
                AreaSettingLine(key: SettingsMap.heyLife).frame(maxWidth: Metrics.Day.lead)
                if shown == .step(.ready) { notifications }
            }
        default: EmptyView()
        }
    }

    private func isListeningBack(_ shown: HeyLifeShown) -> Bool {
        if case .stage(.listenBack) = shown { true } else { false }
    }

    /// What "Only me" does with what he read, and what it turns on.
    private var beforeSaving: String {
        let keeps =
            flow.sample == .practice
            ? "It goes to your computer, which keeps it for future training."
            : flow.isUsingPendant
                ? "Your computer learns from it. Your pendant’s own recording stays."
                : "It goes to your computer, which learns from it, then deletes it."
        return flow.turnsOnWithSave
            ? keeps + " Saving also turns on “Hey Life”, so this iPhone shows when it hears you." : keeps
    }

    /// Hearing him shows as a notification: said only where iPhone won't show it.
    @ViewBuilder private var notifications: some View {
        let status = onboarding.permissions.notifications
        if status != .allowed {
            VStack(spacing: Metrics.Spacing.xs) {
                HeyLifeNote(
                    text: status == .off
                        ? "Notifications are off, so “Life is listening…” can’t show."
                        : "Your iPhone can show “Life is listening…” right when it hears you.")
                QuietChip(
                    status == .off ? "Open Settings" : "Turn on notifications",
                    isBusy: onboarding.permissions.asks[.notifications] == .saving
                ) {
                    if status == .off {
                        openNotificationSettings()
                    } else {
                        // Hey Life only needs notifications ("Life is listening…"), never Focus.
                        Task { await onboarding.permissions.ask(.notifications, pick: 1) }
                    }
                }
                .accessibilityIdentifier(AID.heyLifeNotifications)
            }
        }
    }

    // MARK: What to do

    @ViewBuilder private func foot(_ shown: HeyLifeShown) -> some View {
        switch shown {
        case .away:
            DayWait(words: "Waiting for it")
            notNow
        case .step(let step): foot(step)
        case .stage(let stage): foot(stage)
        }
    }

    @ViewBuilder private func foot(_ stage: HeyLifeFlow.Stage) -> some View {
        switch stage {
        case .checking, .standing: DayWait(words: "Checking")
        case .ask:
            DayButton(title: flow.sample == .practice ? "Start" : "Start reading", act: flow.start)
            DayQuietPair {
                if flow.hasPendant { usePhone }
                cancel
            }
        case .opening:
            if flow.isUsingPendant {
                DayWait(words: "Starts by itself").accessibilityIdentifier(AID.heyLifePendantWait)
                usePhone
            } else {
                DayWait(words: "Opening")
            }
        case .closing: DayWait(words: "Finishing")
        case .micOff:
            DayButton(title: "Open iPhone Settings", act: openAppSettings)
            DayQuiet(title: "Leave it off") {
                if flow.hasPendant || !isWalk { flow.stand() } else { leave?(.later) }
            }
        case .tooShort:
            DayButton(title: "Read again", act: flow.start)
            cancel
        case .listenBack(let sample):
            DayButton(title: "Only me") { flow.save(sample) }
            DayQuietPair {
                DayQuiet(title: flow.sample == .practice ? "Say it again" : "Read again", act: flow.startOver)
                if flow.isKnown { cancel }
            }
        case .saving: DayWait(words: "Saving")
        case .notSaved(let sample, _):
            DayButton(title: "Save again") { flow.save(sample) }
            cancel
        case .noAnswer: noAnswerWays
        case .refused:
            DayButton(title: "Check again", act: flow.checkAgain)
            if isWalk, flow.isKnown { goOn } else { skip }
        case .needsUpdate:
            DayButton(title: PhoneCopy.openUpdates) {
                // First setup has no tab to push a page on: there it comes as a sheet.
                if isWalk {
                    door.open(.settings(.setting("computer/updates")), zoom: .system)
                } else {
                    door.openUpdates()
                }
            }
            DayQuietPair {
                DayQuiet(title: "Check again", act: flow.checkAgain)
                if isWalk, flow.isKnown { goOn } else { skip }
            }
        case .trying:
            DayWait(words: "Listening")
            notNow
        case .heard: EmptyView()
        case .notHeard:
            DayButton(title: "Try again") {
                onboarding.reporter.uiFailure("hey_life", action: "retry")
                flow.tryIt()
            }
            .onAppear { onboarding.reporter.uiFailure("hey_life", action: "shown") }
            notNow
        case .notSure:
            DayButton(title: "Read a few lines more", act: flow.addSample)
            DayQuiet(title: "Say it again", act: flow.tryIt)
            if isWalk { notNow }
        case .cannotAnswer: signInAgain
        case .known, .practiceSaved: onward
        case .ready:
            onward
            if !isWalk { DayQuiet(title: "Try it again", act: flow.tryIt) }
        case .reading: EmptyView()
        }
    }

    @ViewBuilder private func foot(_ step: HeyLifeSetup.Step) -> some View {
        switch step {
        case .computerAway: noAnswerWays
        case .voice:
            DayButton(title: "Teach Life my voice", act: flow.addSample)
            skip
        case .needsPendant:
            let pendantID = zoomID(zoomScope, "pendantPair")
            DayButton(title: "Pair a pendant") { door.open(.pendantPair, zoom: .from(pendantID)) }
                .pageZoomSource(pendantID)
            more
        case .off: if isWalk { onward }
        case .pendantAway:
            DayWait(words: "Waiting for it")
            if isWalk { notNow }
        case .moreVoice:
            moreVoice
            if isWalk { notNow } else { DayQuiet(title: "Try it", act: flow.tryIt) }
        case .aiSignedOut: signInAgain
        case .ready where isWalk:
            onward
            DayQuiet(title: "Try it", act: flow.tryIt)
        case .tryIt, .ready:
            DayButton(title: "Try it", act: flow.tryIt)
            if isWalk { notNow } else { more }
        case .unread:
            DayButton(title: "Check again", act: flow.checkAgain)
            if isWalk { goOn } else { more }
        case .words: EmptyView()
        }
    }

    /// First setup goes on; elsewhere the page has done its work.
    private var onward: some View {
        DayButton(title: isWalk ? "Next" : "Done") { if let leave { leave(.next) } else { dismiss() } }
    }

    /// The trying is never owed.
    private var notNow: some View {
        DayQuiet(title: "Not now") { if let leave { leave(.next) } else { flow.stand() } }
    }

    private var usePhone: some View { DayQuiet(title: "Use my iPhone", act: flow.usePhone) }

    /// First setup has its own "Later" on top, until his voice is known.
    @ViewBuilder private var cancel: some View {
        if flow.isKnown { DayQuiet(title: "Cancel", act: flow.stand) } else { skip }
    }

    @ViewBuilder private var skip: some View {
        if !isWalk { SkipSetupStep(place: .page(.ownerVoice)) { dismiss() } }
    }

    @ViewBuilder private var noAnswerWays: some View {
        DayButton(title: "Try again") {
            onboarding.reporter.uiFailure("hey_life", action: "retry")
            flow.checkAgain()
        }
        .onAppear { onboarding.reporter.uiFailure("hey_life", action: "shown") }
        if isWalk { goOn } else { skip }
    }

    private var goOn: some View { DayQuiet(title: "Go on with my phone") { leave?(.later) } }

    @ViewBuilder private var signInAgain: some View {
        let signInID = zoomID(zoomScope, "aiSignIn")
        DayButton(title: "Sign in again") {
            door.open(.setupStep(.init(id: "ai", isRepair: true)), zoom: .from(signInID))
        }
        .pageZoomSource(signInID)
        if isWalk { notNow }
    }

    /// Clips he already said, when there are enough of them; else a few lines more.
    @ViewBuilder private var moreVoice: some View {
        if flow.isLookingForClips {
            DayWait(words: "Looking for clips of you")
        } else if flow.hasClips {
            let clipsID = zoomID(zoomScope, "voiceClips")
            DayButton(title: "Review clips") {
                if let clips = flow.clipsToReview() { door.open(.ownerVoiceClips(clips), zoom: .from(clipsID)) }
            }
            .pageZoomSource(clipsID)
            if flow.canRecord { DayQuiet(title: "Read a few lines more", act: flow.addSample) }
        } else if flow.canRecord {
            DayButton(title: "Read a few lines more", act: flow.addSample)
        } else {
            HeyLifeNote(text: (flow.voice ?? OwnerVoiceStatus(state: .ready)).fewClipsLine)
        }
    }

    private var more: some View {
        DayQuietPair {
            if flow.canRecord { DayQuiet(title: "Add a voice sample", act: flow.addSample) }
            if flow.canPractice { DayQuiet(title: "Practice “Hey Life”", act: flow.practice) }
        }
    }

    // MARK: While he talks

    private var listener: String { flow.isUsingPendant ? "Your pendant is listening." : "Your iPhone is listening." }

    private var sound: VoiceRingSound? {
        guard !flow.isUsingPendant, case .reading(let start) = flow.stage else { return nil }
        return .init(trace: { flow.trace }, seconds: { $0.timeIntervalSince(start) - SoundTrace.every })
    }

    /// The lines are the picture; what listens to him is under them.
    private func lines(from start: Date) -> some View {
        DayPage(title: "") {
            HeyLifeLines(start: start)
        } middle: {
            VStack(spacing: Metrics.Spacing.s) {
                HeyLifeRing(lit: HeyLifeRing.rays, key: .none, label: listener, isTalking: true, sound: sound)
                    .scaleEffect(Metrics.Day.smallRays / Metrics.Day.rays)
                    .frame(width: Metrics.Day.smallRays, height: Metrics.Day.smallRays)
                HeyLifeNote(text: "\(listener) It stops by itself.")
            }
        } foot: {
            // Its place is kept from the start, so "Start over" stays where it was.
            TimelineView(.explicit([start, start.addingTimeInterval(VoiceSampleLength.enough)])) { context in
                let isEnough = VoiceSampleLength.isEnough(context.date.timeIntervalSince(start))
                // Large text needs that place for what the page says.
                if isEnough || !typeSize.isAccessibilitySize {
                    DayButton(title: "I’ve read it all", act: flow.stop).modifier(Kept(isShown: isEnough))
                        .motion(Motion.standard, value: isEnough)
                }
            }
            DayQuiet(title: "Start over", act: flow.startOver)
        }
    }

    /// "Hey Life" three times, each at its prompt.
    private func prompts(from start: Date) -> some View {
        TimelineView(.periodic(from: start, by: 1)) { context in
            let cue = WakeCue(start: start, now: context.date)
            DayPage(title: Self.title(cue), lead: Self.lead(cue), isSteady: true) {
                HeyLifeRing(
                    lit: HeyLifeRing.rays, key: flow.isUsingPendant ? .pendant(kind, isOff: false) : .mic,
                    label: listener, isTalking: Self.isSpeaking(cue), sound: sound)
            } foot: {
                DayWait(words: listener)
                DayQuiet(title: "Start over", act: flow.startOver)
            }
        }
    }

    private static func isSpeaking(_ cue: WakeCue) -> Bool { if case .speak = cue { true } else { false } }

    private static func title(_ cue: WakeCue) -> String {
        switch cue {
        case .speak: "Say “Hey Life”"
        case .pause: "Wait"
        case .finished: "Thank you"
        }
    }

    private static func lead(_ cue: WakeCue) -> String {
        switch cue {
        case .speak(let turn), .pause(let turn): "\(turn) of 3"
        case .finished: "3 of 3"
        }
    }
}

/// The lines he reads, each word lit at a calm pace to lead his eyes.
private struct HeyLifeLines: View {
    let start: Date

    var body: some View {
        TimelineView(.periodic(from: start, by: 0.2)) { context in
            let lines = VoiceReadAlong.split(
                VoiceRecognitionWords.lines, after: context.date.timeIntervalSince(start))
            let lit = Text(lines.read).foregroundStyle(Palette.fg)
            let rest = Text(lines.ahead).foregroundStyle(Palette.fg.opacity(Metrics.Opacity.earlier))
            Text("\(lit)\(rest)")
                .font(.onboardingRead)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Read this aloud: \(VoiceRecognitionWords.lines)")
    }
}

/// A quiet sentence under the page's own.
private struct HeyLifeNote: View {
    let text: String

    var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: Metrics.Day.lead)
    }
}
