import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The whole day, played once from the night to the evening: what each moment gives, and what is still off with the way
/// to it. A finger moves the sun.
struct DayFinale: View {
    let walk: SetupWalk
    let setUp: (SetupPage) -> Void
    let finish: () -> Void
    /// Without the computer's answer, setup only steps aside: it is back at the next launch.
    let finishLater: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dayPresence) private var presence
    @State private var page = SetupPage.awake
    @State private var isPlaying = false
    @State private var hasPlayed = false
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
                .id(page).transition(Motion.fade)
                .frame(maxWidth: .infinity, minHeight: Metrics.Day.picture, maxHeight: .infinity)
                .dayPart(0)
            VStack(spacing: Metrics.Spacing.xs) {
                Text(page.time).font(.settingsState).monospacedDigit().foregroundStyle(Palette.fg)
                    .contentTransition(.numericText())
                Text(isOn(page) ? page.whenOn : page.whenOff).font(.onboardingLead).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: Metrics.Day.lead, minHeight: Metrics.tapTarget, alignment: .top)
                    .id(page).appears(Motion.words)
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
        .task { await life.refreshSettings() }
    }

    @ViewBuilder private var foot: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            if isPlaying || isOn(page) {
                DayButton(title: "Open Life", act: finish)
                if !isPlaying, let next = off.first { DayQuiet(title: "See what’s off") { page = next } }
            } else {
                DayButton(title: "Set this up") { setUp(page) }
                DayQuiet(title: "Open Life", act: finish)
            }
            if !isPlaying { reporting }
        }
        .frame(maxWidth: .infinity, minHeight: Metrics.Day.foot, alignment: .top)
    }

    /// Developer reporting, said once: on by default, one switch over Life's two (Settings › Privacy keeps each).
    private var reporting: some View {
        let isReporting = isReportingOn ?? settings.value?.isReportingOn ?? true
        return HStack(spacing: Metrics.Spacing.m) {
            Text("Share usage and error reports with Life’s developer. Never your words or recordings.")
                .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            RowSwitch(title: "Share usage and error reports", isOn: isReporting) { isOn in
                isReportingOn = isOn
                Task { if await life.setReporting(isOn) != nil { isReportingOn = nil } }
            }
        }
    }

    /// The computer never told what is left: setup doesn't end on a guess.
    private var noAnswer: some View {
        DayPage(
            title: "No answer from your computer",
            lead: "It may be asleep or offline. Wake it, and Life picks up where you were."
        ) {
            LinkPicture(state: isTrying ? .going : .apart)
        } foot: {
            DayButton(title: "Try again", isBusy: isTrying) {
                isTrying = true
                Task {
                    await onboarding.rereadComputer()
                    isTrying = false
                }
            }
            DayQuiet(title: "Open Life, finish later", act: finishLater)
        }
    }

    /// One moment after the other, once. A finger on the sun, or Reduce Motion, stops it.
    private func play() async {
        guard !hasPlayed, pages.count > 1 else { return }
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
        case .backup: DrivePicture(isBackingUp: isOn).frame(maxWidth: Metrics.Day.lead / 2)
        case .past: PastPicture(weeks: isOn ? 260 : 0)
        case .answers: AnswerPicture(isAnswered: isOn)
        case .health: SleepPicture().padding(.horizontal, Metrics.Spacing.m)
        case .notifications:
            LockScreenPicture(
                notices: isOn ? [LockScreenNotice(title: "Leave in 20 minutes for the station", time: "08:40")] : [])
        case .google: MailPicture(isOn: isOn)
        case .place: MapPicture(isOn: isOn)
        case .pendant: PendantPicture(light: isOn ? 1 : 0, isHanging: true)
        case .voice: KnownVoicePicture(isKnown: isOn)
        case .chats:
            ChatsPicture(apps: walk.chatApps.filter { isOn ? $0.setup == .connected : $0.setup != .off })
        case .plate: KnownVoicePicture(isKnown: isOn)
        }
    }
}
