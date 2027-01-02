import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// "Try again": the computer asked at once, then what to look at there.
struct ReachSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var isTrying = true
    @State private var tries = 0
    /// Everything was read again since it answered.
    @State private var hasRead = false

    var body: some View {
        let state: ReachLook.State =
            isTrying ? .trying : !life.isOutOfReach ? .connected : life.isOffline ? .phoneOffline : .noAnswer
        let address = settings.value?.macStep("reach")?.status
        ReachLook(
            state: state, isAgain: tries > 1, isUpToDate: hasRead,
            needsAddress: address?.needsHim == true || address == .waiting
        ) { if state == .connected { close() } else { isTrying = true } }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .task(id: isTrying) {
            guard isTrying else { return }
            hasRead = false
            await life.refresh()
            let isRead = life.isOutOfReach ? false : await life.rereadSettings()
            guard !Task.isCancelled else { return }
            tries += 1
            hasRead = isRead && !life.isOutOfReach
            isTrying = false
            if !life.isOutOfReach { Haptics.play(.success) }
        }
        // Back by itself, with no try of his running: it is all read again before this says it is up to date.
        .onChange(of: life.isOutOfReach) { _, isOut in
            if isOut { hasRead = false } else if !isTrying, !hasRead { isTrying = true }
        }
    }
}

struct ReachLook: View {
    enum State { case trying, noAnswer, phoneOffline, connected }

    let state: State
    /// It was asked twice already: one more thing to do there.
    var isAgain = false
    /// Connected, and its settings read again.
    var isUpToDate = false
    /// Life has no web address yet, so it answers at home only.
    var needsAddress = false
    let act: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            SetupStage(
                title: title, lead: lead, button: button, isBusy: state == .trying, id: AID.settingsReach, act: act
            ) {
                ReachPicture(state: state)
            } extra: {
                if state == .noAnswer, !isAgain { checks }
            }
            if state == .noAnswer { SettingsNoteLine(text: "Life connects by itself once it answers.") }
        }
        .motion(Motion.standard, value: state)
    }

    private var checks: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            check(.moon, "Is it awake?", "Wake it or press a key.")
            check(.wifi, "Is it online?", "Open any web page on it.")
            check(.life, "Is Life open there?", "Open Life like any other app.")
            check(.lock, "Did it restart?", "After a restart, type the password there once.")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func check(_ mark: Glyph.Mark, _ title: String, _ how: String) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Glyph(mark, size: Metrics.Settings.nameMark).foregroundStyle(Palette.fg)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).background(Palette.tint, in: .circle)
                .accessibilityHidden(true)
            SettingsRowWords(title: title, detail: how, isFlagged: false)
        }
        .accessibilityElement(children: .combine)
    }

    private var title: String {
        switch state {
        case .trying: "Trying your computer"
        case .noAnswer: "Still no answer"
        case .phoneOffline: "This \(DestinationCopy.device) is offline"
        case .connected: "Connected again"
        }
    }

    private var lead: String {
        switch state {
        case .trying: "This takes a few seconds."
        case .noAnswer where isAgain: "Restart the computer, then open Life there."
        case .noAnswer:
            "Check these at your computer." + (needsAddress ? " Away from home, it also needs a web address." : "")
        case .phoneOffline: "Turn off Airplane Mode, or join a Wi-Fi network. Life then connects by itself."
        case .connected: isUpToDate ? "Life is up to date." : "Life can reach your computer again."
        }
    }

    private var button: String {
        switch state {
        case .trying: "Trying"
        case .noAnswer, .phoneOffline: "Try again"
        case .connected: "Done"
        }
    }
}

/// This iPhone, his computer, and the link between them: running while it is tried, whole once it answered. The one
/// that is not there is dimmed or dark.
private struct ReachPicture: View {
    let state: ReachLook.State

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            HandsetPicture().frame(height: Metrics.Settings.reachHandset)
            link.frame(maxWidth: Metrics.Settings.reachLink).frame(height: Metrics.Settings.reachLine)
            LaptopPicture(screen: state == .connected ? .life : .dark)
                .frame(maxWidth: Metrics.Settings.reachLaptop)
                .opacity(state == .phoneOffline ? Metrics.Opacity.faded : 1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, Metrics.Spacing.m)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var link: some View {
        switch state {
        case .trying: RunningLink()
        case .connected: Capsule().fill(Palette.ok)
        case .noAnswer, .phoneOffline:
            HStack(spacing: Metrics.Spacing.l) {
                Capsule().fill(Palette.faint)
                Capsule().fill(Palette.faint)
            }
        }
    }
}

/// Dashes on their way to the computer; still under Reduce Motion.
private struct RunningLink: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Set once on appear: the render server repeats it, never a body per frame.
    @State private var isMoving = false

    private static let dash: CGFloat = 8

    var body: some View {
        MiddleLine()
            .stroke(
                Palette.fg,
                style: StrokeStyle(
                    lineWidth: Metrics.Settings.reachLine, dash: [Self.dash], dashPhase: isMoving ? -Self.dash * 2 : 0)
            )
            .animation(
                reduceMotion ? nil : .linear(duration: 0.6).repeatForever(autoreverses: false), value: isMoving
            )
            .onAppear { isMoving = !reduceMotion }
    }
}

private struct MiddleLine: Shape {
    nonisolated func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        return path
    }
}

#if DEBUG
    private struct ReachPreview: View {
        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xxl) {
                    ForEach([ReachLook.State.trying, .noAnswer, .phoneOffline, .connected], id: \.self) {
                        ReachLook(state: $0) { /* made up */  }
                    }
                    ReachLook(state: .noAnswer, needsAddress: true) { /* made up */  }
                    ReachLook(state: .connected, isUpToDate: true) { /* made up */  }
                    ReachLook(state: .noAnswer, isAgain: true) { /* made up */  }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.raised)
        }
    }

    #Preview("Try again") { ReachPreview() }
    #Preview("Try again, dark") { ReachPreview().preferredColorScheme(.dark) }
    #Preview("Try again, large text") { ReachPreview().dynamicTypeSize(.accessibility3) }
#endif
