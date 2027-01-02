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
    @Environment(LifeSettingsActions.self) private var actions
    @State private var eligible: String?
    @State private var community: String?

    private var pages: [SetupPage] { walk.dayPages }
    /// Only phone pages drive "See what's off" and "Set this up"; computer moments stay read-only status.
    private var off: [SetupPage] { pages.filter { $0.isPhonePage && !isOn($0) } }
    private func isOn(_ page: SetupPage) -> Bool { walk.standing(page) == .lit }

    var body: some View {
        DaySwap(id: community, value: community) { show in
            if let show {
                CommunityInvitation(client: show, finish: finish)
            } else {
                day.task(id: walk.hasUnresolvedHostVoiceOrPendant) { await retryUnresolvedSteps() }
                    .task {
                        guard !onboarding.isAgain else { return }
                        eligible = await actions.reportingInvitation()
                    }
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
        if let eligible { community = eligible } else { finish() }
    }

    /// Every line has its room from the start, so nothing jumps once the day has played.
    private var foot: some View {
        let isSettingUp = !isPlaying && page.isPhonePage && !isOn(page)
        return VStack(spacing: Metrics.Spacing.xs) {
            if off.isEmpty {
                DayButton(title: eligible == nil ? "Open Life" : "Continue", act: leaveDay)
            } else {
                DayButton(title: isSettingUp ? "Set this up" : "See what’s off") {
                    if isSettingUp { setUp(page) } else if let next = off.first { page = next }
                }
                .modifier(Kept(isShown: !isPlaying))
                // Always here: a tap that comes late still opens Life.
                DayQuiet(title: eligible == nil ? "Open Life" : "Continue", act: leaveDay)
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
    @Environment(VaultStore.self) private var vault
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
        case .logins:
            Glyph(.key, size: 44).foregroundStyle(isOn ? Palette.fg : Palette.muted)
        case .unlock:
            UnlockKeyPicture(
                usesTouchID: vault.status?.biometry.sensor == .touch, teeth: isOn ? UnlockKeyPicture.longest : 0,
                isKept: isOn)
        case .chats:
            ChatsPicture(apps: walk.chatApps.filter { isOn ? $0.setup == .connected : $0.setup != .off })
        case .plate: KnownVoicePicture(isKnown: isOn)
        }
    }
}

private struct CommunityInvitation: View {
    let client: String
    let finish: () -> Void
    @Environment(LifeSettingsActions.self) private var actions
    @State private var usage = false
    @State private var errors = false
    @State private var expanded = false
    @State private var saving = false
    @State private var failed = false

    var body: some View {
        GeometryReader { space in
            let wide = space.size.width >= 800
            HStack(spacing: Metrics.Spacing.l) {
                if wide {
                    CommunityMark(usage: usage, errors: errors)
                        .scaleEffect(min(2.5, space.size.height / 160))
                        .frame(maxWidth: .infinity)
                }
                VStack(spacing: Metrics.Spacing.s) {
                    ScrollView {
                        VStack(spacing: Metrics.Spacing.m) {
                            if !wide {
                                CommunityMark(usage: usage, errors: errors)
                                    .scaleEffect(space.size.height < 720 ? 0.75 : 1)
                                    .frame(height: space.size.height < 720 ? 100 : 138)
                            }
                            VStack(alignment: wide ? .leading : .center, spacing: Metrics.Spacing.s) {
                                Text("Help make Life better for everyone")
                                    .font(.onboardingTitle).foregroundStyle(Palette.fg)
                                    .accessibilityAddTraits(.isHeader)
                                Text("Life is open source. A problem you share can be fixed for everyone.")
                                    .font(.onboardingLead).foregroundStyle(Palette.muted)
                            }
                            .multilineTextAlignment(wide ? .leading : .center)
                            choices
                        }
                        .padding(.bottom, Metrics.Spacing.m)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .scrollIndicators(.hidden)
                    footer
                }
                .frame(maxWidth: Metrics.Day.column)
            }
            .padding(.horizontal, Metrics.gutter)
            .frame(maxWidth: 960)
            .frame(maxWidth: .infinity)
        }
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            choice("Share feature usage", "Which features you use, and how setup and sync go", $usage)
            choice("Share error reports", "What kind of crash or error happened", $errors)
            Text(
                "Reports go to Life’s developer through PostHog EU, which sees your IP address. They never include your words, messages or recordings."
            )
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(
                        "Feature usage, like “Asked a question”. Counts and time spent. How setup, pairing, voice training, sync and updates went. Network, permission and settings changes, and the pendant’s version. Once a day, the computer’s type, memory size and system, and whether a phone, pendant, backup, agents and voice are on."
                    )
                    Text(
                        "Error reports, like “An update failed”. The kind of failure, any error number, which part of Life and how often. For AI, which provider and whether it was a limit, sign-in or update."
                    )
                    Text("Both carry the app version, the system and a random ID, a different one for each switch.")
                    Text("Never names, accounts, searches, answers or error text.")
                }
            } label: {
                Text("What’s in a report").font(.bodyStrong).foregroundStyle(Palette.fg)
                    .frame(minHeight: Metrics.tapTarget)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("One choice for your phones and computer.")
                if failed {
                    Text("Check your saved choices in Settings → Privacy.")
                } else if usage || errors {
                    Text("Reports start when you open Life.")
                } else {
                    Text("No reports are sent.")
                }
                if !failed { Text("Change anytime in Settings → Privacy.") }
            }
        }
        .font(.line).foregroundStyle(Palette.muted)
        .fixedSize(horizontal: false, vertical: true)
        .disabled(saving)
    }

    @ViewBuilder private var footer: some View {
        if failed {
            Text("Your computer didn’t answer. Your choice may not be saved.")
                .font(.line).foregroundStyle(Palette.flag)
        }
        DayButton(title: failed ? "Try again" : "Open Life", isBusy: saving) {
            guard !saving else { return }
            saving = true
            Task {
                failed = !(await actions.setReporting(client: client, usage: usage, errors: errors))
                saving = false
                if !failed { finish() }
            }
        }
        if failed { DayQuiet(title: "Open Life", act: finish).disabled(saving) }
    }

    private func choice(_ title: LocalizedStringKey, _ detail: LocalizedStringKey, _ value: Binding<Bool>) -> some View
    {
        Toggle(isOn: value) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(detail)
            }
        }
        .tint(Palette.switchOn)
        .padding(.trailing, Metrics.Spacing.xs)
    }
}

private struct CommunityMark: View {
    let usage: Bool
    let errors: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    // The points inside Life’s letter on a staggered grid.
    private static let rows = [
        [170, 204, 238, 272, 306],
        [187, 221, 255],
        [204, 238],
        [187, 221, 255],
        [170, 204, 238],
        [187, 221],
        [170, 204, 238],
        [153, 187, 221],
        [170, 204],
        [153, 187, 221],
        [136, 170, 204],
        [153, 187, 221],
        [136, 170, 204],
        [119, 153, 187],
        [136, 170, 204],
        [119, 153, 187],
        [102, 136, 170, 476],
        [119, 153, 187, 459],
        [102, 136, 170, 408, 442],
        [85, 119, 153, 357, 391, 425, 459],
        [34, 68, 102, 136, 170, 204, 238, 272, 306, 340, 374, 408, 442],
    ]

    var body: some View {
        ZStack {
            ForEach(Self.rows.indices, id: \.self) { row in
                ForEach(Self.rows[row], id: \.self) { x in
                    dot(x, row)
                }
            }
        }
        .frame(width: 98)
        .accessibilityHidden(true)
    }

    private func dot(_ x: Int, _ row: Int) -> some View {
        let lit = row < 13 ? usage : errors
        let seed = (x * 7 + row * 11) % 31
        let size = CGFloat(4 + seed % 3)
        let delay = Double(abs(row - (row < 13 ? 7 : 19))) * 0.035
        return Circle()
            .fill(lit ? Palette.faceHues[seed % 7].color : Palette.fg)
            .frame(width: size, height: size)
            .opacity(lit ? 1 : 0.45 + Double(seed) / 55)
            .scaleEffect(lit ? 1.12 : 1)
            .offset(x: CGFloat(x - 246) / 5, y: CGFloat(row * 30 - 298) / 5)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.32).delay(lit ? delay : 0), value: lit)
    }
}
