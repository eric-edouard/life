import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The whole day, played once from the night to the evening: what each moment gives, and what phone steps are still off.
/// Computer moments are optional read-only status; Open Life never waits on the computer. A finger moves the sun.
struct DayFinale: View {
    let walk: SetupWalk
    @Binding var hasPlayed: Bool
    let setUp: (SetupPage) -> Void
    let finish: () -> Void
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dayPresence) private var presence
    @State private var page = SetupPage.health
    @State private var isPlaying = false
    @State private var isTrying = false
    @State private var community = false

    private var pages: [SetupPage] { walk.dayPages }
    /// Only phone pages drive "See what's off" and "Set this up"; computer moments stay read-only status.
    private var off: [SetupPage] { pages.filter { $0.isPhonePage && !isOn($0) } }
    private func isOn(_ page: SetupPage) -> Bool { walk.standing(page) == .lit }

    var body: some View {
        DaySwap(id: community, value: community) { show in
            if show {
                CommunityInvitation(finish: finish)
            } else {
                day.task(id: walk.hasUnresolvedHostVoiceOrPendant) { await retryUnresolvedSteps() }
            }
        }
    }

    private func retryUnresolvedSteps() async {
        guard walk.hasUnresolvedHostVoiceOrPendant else { return }
        for _ in 0..<5 {
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            guard !Task.isCancelled, walk.hasUnresolvedHostVoiceOrPendant else { return }
            await onboarding.rereadComputer()
        }
    }

    private var day: some View {
        VStack(spacing: Metrics.Spacing.l) {
            DayMomentPicture(page: page, isOn: isOn(page), walk: walk)
                .opacity(isOn(page) ? 1 : Metrics.Opacity.dim)
                .saturation(isOn(page) ? 1 : 0)
                .id(page).transition(Motion.nextPicture)
                .frame(maxWidth: .infinity, minHeight: Metrics.Day.picture, maxHeight: .infinity)
                .dayPart(0)
            VStack(spacing: Metrics.Spacing.xs) {
                Text(page.time).font(.settingsState).monospacedDigit().foregroundStyle(Palette.fg)
                    .contentTransition(.numericText())
                Text(isOn(page) ? page.whenOn : page.whenOff).font(.onboardingLead).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: Metrics.Day.lead, minHeight: Metrics.tapTarget, alignment: .top)
                    .id(page).appears(Motion.words, reduced: Motion.replaces)
            }
            .dayPart(1)
            DayScrubber(
                pages: pages, isOn: isOn,
                page: Binding {
                    page
                } set: {
                    isPlaying = false
                    page = $0
                }
            )
            .frame(maxWidth: DayArc.box.width)
            .dayPart(2)
            foot.dayPart(3)
        }
        .padding(.horizontal, Metrics.gutter)
        .frame(maxWidth: Metrics.Day.column)
        .frame(maxWidth: .infinity)
        .motion(Motion.onboardingStep, value: page)
        .onAppear { if let first = pages.first, !pages.contains(page) { page = first } }
        .task(id: presence.isShown) { if presence.isShown { await play() } }
    }

    private func leaveDay() {
        if onboarding.isAgain { finish() } else { community = true }
    }

    /// Every line has its room from the start, so nothing jumps once the day has played.
    private var foot: some View {
        let isSettingUp = !isPlaying && page.isPhonePage && !isOn(page)
        return VStack(spacing: Metrics.Spacing.xs) {
            if off.isEmpty {
                DayButton(title: onboarding.isAgain ? "Open Life" : "Continue", act: leaveDay)
            } else {
                DayButton(title: isSettingUp ? "Set this up" : "See what’s off") {
                    if isSettingUp { setUp(page) } else if let next = off.first { page = next }
                }
                .modifier(Kept(isShown: !isPlaying))
                // Always here: a tap that comes late still opens Life.
                DayQuiet(title: onboarding.isAgain ? "Open Life" : "Continue", act: leaveDay)
            }
            if walk.hasUnresolvedHostVoiceOrPendant {
                offlineVoiceRetry.modifier(Kept(isShown: !isPlaying))
            }
        }
        .frame(maxWidth: .infinity, minHeight: Metrics.Day.foot, alignment: .top)
        .motion(Motion.onboardingStep, value: isPlaying)
    }

    /// Non-blocking retry when the computer hasn't answered with voice/pendant setup facts yet.
    private var offlineVoiceRetry: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Text("Computer offline. Voice setup unchecked.")
                .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            QuietChip(title: isTrying ? "Checking" : "Try again") {
                guard !isTrying else { return }
                onboarding.reporter.uiFailure("onboarding", action: "retry")
                isTrying = true
                Task {
                    await onboarding.rereadComputer()
                    isTrying = false
                }
            }
            .disabled(isTrying)
        }
        .onAppear { onboarding.reporter.uiFailure("onboarding", action: "shown") }
        .onDisappear { onboarding.reporter.clearUiFailure("onboarding") }
    }

    /// One moment after the other, once. A finger on the sun, or Reduce Motion, stops it.
    private func play() async {
        guard pages.count > 1 else { return }
        // Back from setting one thing up: straight to what is still off.
        guard !hasPlayed else {
            page = off.first ?? pages[pages.count - 1]
            return
        }
        hasPlayed = true
        if reduceMotion {
            page = off.first ?? pages[0]
            return
        }
        (page, isPlaying) = (pages[0], true)
        for next in pages.dropFirst() {
            do { try await Task.sleep(for: .milliseconds(1100)) } catch { return }
            guard isPlaying, !Task.isCancelled else { return }
            page = next
        }
        do { try await Task.sleep(for: .milliseconds(1100)) } catch { return }
        isPlaying = false
    }
}

/// A moment's own picture, as its page drew it.
struct DayMomentPicture: View {
    let page: SetupPage
    let isOn: Bool
    let walk: SetupWalk
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?

    var body: some View {
        switch page {
        case .awake: NightPicture(isAwake: isOn)
        case .backup: BackupPicture(isOn: isOn)
        case .past: PastPicture(weeks: isOn ? 260 : 0, unlit: isOn ? 0.13 : 0.4)
        case .answers: AnswerPicture(isAnswered: isOn)
        case .health: SleepPicture().padding(.horizontal, Metrics.Spacing.m)
        case .notifications:
            DayLockPicture(isOn: isOn)
        case .google: MailPicture()
        case .place: MapPicture(isOn: isOn)
        case .pendant: WornPendantPicture(light: isOn ? 1 : 0, isSquare: CaptureStore.pairedKind == .limitless)
        case .voice: KnownVoicePicture(isKnown: isOn)
        case .recordingPrivacy:
            RecordingExample(
                choice: settings?.value?.recordingPrivacy ?? RecordingPrivacy(myConversations: true, keepsAudio: true))
        case .chats:
            ChatsPicture(apps: walk.chatApps.filter { isOn ? $0.setup == .connected : $0.setup != .off })
        case .plate: KnownVoicePicture(isKnown: isOn)
        }
    }
}

private struct CommunityInvitation: View {
    let finish: () -> Void
    @Environment(LifeSettingsActions.self) private var actions
    @State private var choices: [String: Bool]?
    @State private var edits: [String: Bool] = [:]
    @State private var attempt = 0
    @State private var checking = true
    @State private var saving = false
    @State private var problem: String?

    var body: some View {
        DayPage(
            title: "Help make Life better for everyone",
            lead:
                "Life is open source. If pairing keeps failing, your reports can show us which step needs a fix."
        ) {
            CommunitySun(count: (choices ?? [:]).merging(edits) { _, new in new }.values.filter { $0 }.count)
        } middle: {
            VStack(spacing: Metrics.Spacing.m) {
                if let choices {
                    choice("reporting.analytics", "Share usage", "Feature counts, timing, setup and sync", choices)
                    choice("reporting.diagnostics", "Share diagnostics", "Crash and error categories", choices)
                    Text(
                        "Life’s developer gets reports through PostHog EU. They include platform, build and a random ID per switch. PostHog sees your IP address. No messages or recordings."
                    )
                    if choices.values.contains(true) {
                        Text("Earlier versions switched these on automatically.")
                    }
                    Text("Change anytime in Settings → Privacy.")
                } else if checking {
                    Text("Checking your choices…")
                } else {
                    Text("Can’t reach your computer. You can choose later in Settings → Privacy.")
                    DayQuiet(title: "Try again") { attempt += 1 }
                }
                if let problem { Text(problem) }
            }
            .font(.line).foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .disabled(saving)
        } foot: {
            if edits.isEmpty {
                DayButton(title: "Open Life", act: finish)
            } else {
                DayButton(title: "Save and open Life", isBusy: saving) {
                    guard !saving else { return }
                    saving = true
                    Task {
                        problem = await actions.setReporting(edits)
                        saving = false
                        if problem == nil { finish() }
                    }
                }
                DayQuiet(title: problem == nil ? "Skip changes" : "Open Life", act: finish).disabled(saving)
            }
        }
        .task(id: attempt) {
            checking = true
            choices = await actions.readReporting()
            checking = false
        }
    }

    private func choice(_ key: String, _ title: String, _ detail: String, _ held: [String: Bool]) -> some View {
        Toggle(
            isOn: Binding {
                edits[key] ?? held[key] ?? false
            } set: { wanted in
                edits[key] = held[key] == wanted ? nil : wanted
            }
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(detail)
            }
        }
    }
}

/// Five little faces under the same rising sun as the day the owner just played.
private struct CommunitySun: View {
    let count: Int

    var body: some View {
        ZStack {
            ZStack {
                ForEach(0..<12, id: \.self) { ray in
                    Capsule().fill(Palette.ai).frame(width: 3, height: 9)
                        .offset(y: -31).rotationEffect(.degrees(Double(ray) * 30))
                }
                Circle().fill(Palette.ai).frame(width: 40, height: 40)
            }
            .scaleEffect(1 + CGFloat(count) * 0.1)
            .offset(y: -29 - CGFloat(count) * 6)
            ForEach(-2..<3, id: \.self) { i in
                let color = i == 0 ? Palette.ai : abs(i) == 1 ? Palette.fg : Palette.ok
                VStack(spacing: 4) {
                    HStack(spacing: 6) {
                        Circle().fill(Palette.raised).frame(width: 3, height: 3)
                        Circle().fill(Palette.raised).frame(width: 3, height: 3)
                    }
                    .frame(width: 26, height: 26).background(color, in: Circle())
                    Capsule().fill(color).frame(width: 42, height: 20)
                }
                .rotationEffect(.degrees(Double(i) * 8))
                .offset(x: CGFloat(i) * 42, y: 44 - CGFloat(i * i) * 7)
            }
        }
        .motion(Motion.onboardingStep, value: count)
        .accessibilityHidden(true)
    }
}
