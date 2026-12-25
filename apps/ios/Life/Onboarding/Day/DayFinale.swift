import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The whole day, played once from the night to the evening: what each moment gives, and what is still off with the way
/// to it. A finger moves the sun.
struct DayFinale: View {
    let walk: SetupWalk
    @Binding var hasPlayed: Bool
    let setUp: (SetupPage) -> Void
    let finish: () -> Void
    /// Without the computer's answer, setup only steps aside: it is back at the next launch.
    let finishLater: () -> Void
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dayPresence) private var presence
    @State private var page = SetupPage.awake
    @State private var isPlaying = false
    @State private var isTrying = false
    /// His tap on the reporting line, shown before Life's read confirms it.
    @State private var isReportingOn: Bool?

    private var pages: [SetupPage] { walk.dayPages }
    private var off: [SetupPage] { pages.filter { !isOn($0) } }
    private func isOn(_ page: SetupPage) -> Bool { walk.standing(page) == .lit }

    var body: some View {
        if walk.canEnd { day } else { noAnswer }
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
        .task { await settingsActions.refreshSettings() }
    }

    /// Every line has its room from the start, so nothing jumps once the day has played.
    private var foot: some View {
        let isSettingUp = !isPlaying && !isOn(page)
        return VStack(spacing: Metrics.Spacing.xs) {
            if off.isEmpty {
                DayButton(title: "Open Life", act: finish)
            } else {
                DayButton(title: isSettingUp ? "Set this up" : "See what’s off") {
                    if isSettingUp { setUp(page) } else if let next = off.first { page = next }
                }
                .modifier(Kept(isShown: !isPlaying))
                // Always here: a tap that comes late still opens Life.
                DayQuiet(title: "Open Life", act: finish)
            }
            reporting.modifier(Kept(isShown: !isPlaying))
        }
        .frame(maxWidth: .infinity, minHeight: Metrics.Day.foot, alignment: .top)
        .motion(Motion.onboardingStep, value: isPlaying)
    }

    /// Developer reporting, said once: on by default, one switch over Life's two (Settings › Privacy keeps each).
    private var reporting: some View {
        let isReporting = isReportingOn ?? settings.value?.isReportingOn ?? true
        return HStack(spacing: Metrics.Spacing.xs) {
            Text(isReporting ? "Usage and errors go to Life’s developer." : "Nothing goes to Life’s developer.")
                .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            QuietChip(title: isReporting ? "Turn off" : "Turn on") {
                isReportingOn = !isReporting
                Task { if await settingsActions.setReporting(!isReporting) != nil { isReportingOn = nil } }
            }
        }
    }

    /// The computer never told what is left: setup doesn't end on a guess.
    private var noAnswer: some View {
        DayPage(
            title: "No answer from your computer",
            lead: "It may be asleep or offline.\nWake it, and Life picks up where you were."
        ) {
            LinkPicture(state: isTrying ? .going : .apart)
        } foot: {
            DayButton(title: "Try again", isBusy: isTrying) {
                onboarding.reporter.uiFailure("onboarding", action: "retry")
                isTrying = true
                Task {
                    await onboarding.rereadComputer()
                    isTrying = false
                }
            }
            DayQuiet(title: "Open Life, finish later", act: finishLater)
        }
        // Woken, it is found without a tap.
        .onAppear { onboarding.reporter.uiFailure("onboarding", action: "shown") }
        .onDisappear { onboarding.reporter.clearUiFailure("onboarding") }
        .task {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
                await onboarding.rereadComputer()
            }
        }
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
        case .chats:
            ChatsPicture(apps: walk.chatApps.filter { isOn ? $0.setup == .connected : $0.setup != .off })
        case .plate: KnownVoicePicture(isKnown: isOn)
        }
    }
}
