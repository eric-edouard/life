import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// What only his computer can finish, one stage for all of it: the Life window to look for there, the steps left, and
/// the way to open that window again. It reads again by itself while the window waits.
struct FinishAtComputer: View {
    let step: FinishStep
    /// His tap that led here already asked for the window.
    let opensAtOnce: Bool
    /// It is back within a week of its last fix.
    let didNotHold: Bool
    let onDone: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates
    @State private var isOpening = false
    @State private var failure: String?
    /// How many times the window opened from here: each one starts the reading over.
    @State private var opened = 0
    /// His tap opened it: an older computer can say "needed" for a while still.
    @State private var hasOpened = false
    /// The computer said the window was there: only then can the step be needed again.
    @State private var wasThere = false
    @Environment(\.dayPresence) private var presence
    @State private var last: FinishStage?

    /// Close together while he is likely at the computer, then slower: an hour in all, as long as Life waits there.
    private static let soon = (looks: 120, gap: Duration.seconds(3))
    private static let later = (looks: 216, gap: Duration.seconds(15))

    init(
        step: FinishStep, opensAtOnce: Bool = false, didNotHold: Bool = false, onDone: @escaping () -> Void
    ) {
        (self.step, self.opensAtOnce, self.didNotHold, self.onDone) = (step, opensAtOnce, didNotHold, onDone)
    }

    var body: some View {
        let now = FinishStage(
            step, view: settings.value, isOutOfReach: reachability.isOutOfReach, hasJustAsked: hasOpened,
            didNotHold: didNotHold,
            system: ComputerSystem(hostUpdates.platform))
        // Its page of the phone's setup is leaving: it goes as it was.
        let stage = presence.isShown ? now : last ?? now
        let isWatching = scenePhase == .active && (stage.state.isWaiting || hasOpened && stage.state == .ask)
        FinishStageLook(
            stage: stage, isOpening: isOpening, failure: stage.state == .noAnswer ? nil : failure
        ) { if [.done, .leftOff].contains(stage.state) { onDone() } else { open() } }
        .onChange(of: now, initial: true) { if presence.isShown { last = now } }
        .onChange(of: now.state) { _, now in
            failure = nil
            // Nothing waits there any more: opening it is the next thing again. No answer in between says nothing.
            if now == .open || now == .locked { wasThere = true }
            if now == .ask, wasThere { (hasOpened, wasThere) = (false, false) }
            if now == .done { Haptics.play(.success) }
        }
        .task { if opensAtOnce, stage.state == .ask { open() } }
        .task(id: isWatching ? opened + 1 : 0) { if isWatching { await watch() } }
    }

    /// The page closing, the step done or Life's own wait ending stops it.
    private func watch() async {
        for look in 0..<(Self.soon.looks + Self.later.looks) {
            let gap = look < Self.soon.looks ? Self.soon.gap : Self.later.gap
            do { try await Task.sleep(for: gap) } catch { return }
            await settingsActions.refreshSettings()
        }
    }

    private func open() {
        guard !isOpening else { return }
        (isOpening, failure) = (true, nil)
        Task {
            // Back on the network since: only a read says so.
            if reachability.isOutOfReach { await settingsActions.refreshSettings() }
            failure = await settingsActions.openMacSetupStep(step.rawValue)
            (hasOpened, wasThere) = (failure == nil, false)
            opened += 1
            isOpening = false
        }
    }
}

extension ComputerSystem {
    init(_ platform: HostUpdate.Platform?) {
        self =
            switch platform {
            case .mac: .mac
            case .windows: .windows
            case nil: .unknown
            }
    }
}

/// The stage as a sheet of its own.
struct FinishAtComputerSheet: View {
    let step: FinishStep
    let close: () -> Void

    var body: some View {
        FinishAtComputer(step: step, opensAtOnce: true, onDone: close)
            .sheetScroll { SheetHeader(close: close) }
            .fittedSheet()
    }
}

/// The way to it from any page: the sheet, whose window opens at once.
struct ComputerStepButton: View {
    let step: String
    let title: String
    let isWaiting: Bool
    var kind = PillStyle.Kind.filled
    @Environment(LifeReachability.self) private var reachability
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    var body: some View {
        let buttonID = zoomID(zoomScope, step)
        Button(isWaiting ? "Waiting for your computer" : title) {
            if let step = FinishStep(rawValue: step) {
                door?.open(.settings(.finishAtComputer(step)), zoom: .from(buttonID))
            }
        }
        .buttonStyle(.pill(isWaiting ? .quiet : kind))
        .pageZoomSource(buttonID)
        .disabled(reachability.isOutOfReach)
        .accessibilityIdentifier(AID.macStep(step))
    }
}

/// How the stage looks, whatever it finishes.
struct FinishStageLook: View {
    let stage: FinishStage
    var isOpening = false
    var failure: String?
    let act: () -> Void
    @Environment(\.isSetupDay) private var isSetupDay

    var body: some View {
        SetupStage(
            title: isSetupDay && stage.state == .ask ? "Finish at your computer" : stage.title, lead: stage.lead,
            lines: stage.lines, failure: failure,
            button: stage.button(isOpening: isOpening),
            isMain: !stage.isTheirs, isBusy: isOpening, id: AID.finishAct, act: act
        ) {
            // Asked for, its window is what the steps name, a few seconds before the computer says it is open.
            FinishPicture(
                state: stage.state == .ask && stage.isTheirs ? .open : stage.state, window: stage.window,
                system: stage.system
            )
            .frame(maxWidth: Metrics.Settings.finishLaptop)
        }
        .motion(Motion.standard, value: stage)
    }
}

extension EnvironmentValues {
    /// The stage is a page of the phone's setup: laid out as its other pages, and opened by the tap before it.
    @Entry var isSetupDay = false
}

/// A setup's one stage: its picture, what it is, what the page adds (`extra`), its steps and one button.
struct SetupStage<Picture: View, Extra: View>: View {
    let title: String
    let lead: String
    var lines: [FinishLine] = []
    /// What he types first: his Google address, under what the stage is.
    var address: Binding<String>?
    var failure: String?
    let button: String?
    /// What else the button will say here: it keeps the height of the highest.
    var buttonAlsoSays: [String] = []
    var isMain = true
    var isBusy = false
    /// False while something it needs is still missing.
    var canAct = true
    let id: String
    let act: () -> Void
    /// Other ways to do it, quieter, under the button.
    var others: [SetupChoice] = []
    @ViewBuilder let picture: Picture
    /// What he fills in or uses here, between the words and the steps.
    @ViewBuilder let extra: Extra
    @Environment(\.isSetupDay) private var isSetupDay

    var body: some View {
        if isSetupDay {
            DayPage(title: title, lead: lead) {
                picture
            } middle: {
                VStack(spacing: Metrics.Spacing.m) {
                    extra
                    steps
                    SettingsFailure(text: failure)
                }
                .frame(maxWidth: Metrics.Day.lead)
            } foot: {
                action
            }
        } else {
            card
        }
    }

    private var card: some View {
        VStack(spacing: Metrics.Spacing.l) {
            picture
            VStack(spacing: Metrics.Spacing.s) {
                Text(title).font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                Balanced { Text(lead).font(.titleLight).foregroundStyle(Palette.muted) }
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            extra
            steps
            SettingsFailure(text: failure).frame(maxWidth: .infinity, alignment: .leading)
            action
        }
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var steps: some View {
        if let address {
            SignInField(prompt: "Your Google address", text: address, content: .emailAddress)
        }
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                ForEach(lines, id: \.words) { FinishLineRow(line: $0) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private var action: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if let button {
                Button(action: act) { SteadyLabel(words: button, others: buttonAlsoSays) }
                    .buttonStyle(.pill(isMain ? .filled : .quiet, isBusy: isBusy))
                    .disabled(isBusy || !canAct)
                    .accessibilityIdentifier(id)
            }
            // By place: a button whose words change stays the same button.
            ForEach(Array(others.enumerated()), id: \.offset) { _, other in
                Button(other.words, action: other.act)
                    .buttonStyle(.pill(other.isMain ? .filled : .quiet, isBusy: other.isBusy))
                    .disabled(isBusy || other.isBusy)
            }
        }
    }
}

extension SetupStage where Extra == EmptyView {
    init(
        title: String, lead: String, lines: [FinishLine] = [], address: Binding<String>? = nil, failure: String? = nil,
        button: String?, buttonAlsoSays: [String] = [],
        isMain: Bool = true, isBusy: Bool = false, canAct: Bool = true, id: String, act: @escaping () -> Void,
        others: [SetupChoice] = [],
        @ViewBuilder picture: () -> Picture
    ) {
        self.init(
            title: title, lead: lead, lines: lines, address: address, failure: failure, button: button,
            buttonAlsoSays: buttonAlsoSays, isMain: isMain,
            isBusy: isBusy, canAct: canAct,
            id: id, act: act, others: others, picture: picture, extra: { EmptyView() })
    }
}

struct SetupChoice {
    let words: String
    var isMain = false
    var isBusy = false
    let act: () -> Void
}

/// One step: its mark, its words, and why it waits or stopped.
private struct FinishLineRow: View {
    let line: FinishLine
    @ScaledMetric(relativeTo: .body) private var mark = Metrics.Settings.stepMark
    @ScaledMetric(relativeTo: .body) private var column = Metrics.Settings.stepColumn

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            dot.frame(width: mark, height: mark).frame(width: column)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(line.words).font(line.mark == .now ? .rowTitle : .titleLight)
                    .foregroundStyle(line.mark == .now ? Palette.fg : Palette.muted)
                if let note = line.note {
                    Text(note).font(.line).foregroundStyle(Palette.muted)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line.words)
        .accessibilityValue([spoken, line.note].compactMap(\.self).joined(separator: ". "))
    }

    @ViewBuilder private var dot: some View {
        switch line.mark {
        case .done: Glyph(.tick, size: mark * 0.8).foregroundStyle(Palette.ok)
        case .now: Circle().fill(Palette.fg)
        case .next: Circle().fill(Palette.tint)
        case .stopped:
            Circle().fill(Palette.flag).overlay { Glyph(.close, size: mark * 0.6).foregroundStyle(Palette.on) }
        }
    }

    private var spoken: String {
        switch line.mark {
        case .done: "Done"
        case .now: "Now"
        case .next: "Next"
        case .stopped: "Stopped here"
        }
    }
}

/// His computer with the Life window on it, or why it can't be seen. The window is drawn as the real one is laid out:
/// its question on the left at the top, its answer at the right of its foot.
struct FinishPicture: View {
    let state: FinishStage.State
    let window: FinishWindow?
    var system = ComputerSystem.unknown

    var body: some View {
        LaptopPicture(screen: .dark)
            .overlay {
                GeometryReader { space in
                    let scale: CGFloat = space.size.width / LaptopPicture.box.width
                    let glass = LaptopPicture.glass
                    screen(scale)
                        .frame(width: glass.width * scale, height: glass.height * scale)
                        .clipShape(.rect(cornerRadius: LaptopPicture.glassRadius * scale, style: .continuous))
                        .offset(x: glass.minX * scale, y: glass.minY * scale)
                }
            }
            .dynamicTypeSize(.large)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(spoken)
    }

    @ViewBuilder private func screen(_ scale: CGFloat) -> some View {
        switch state {
        case .noAnswer: Color.black
        case .done:
            Palette.paper.overlay {
                Glyph(.tick, size: LaptopPicture.glass.height * scale * 0.5).foregroundStyle(Palette.ok)
            }
        case .locked:
            Palette.paper.overlay { wallpaper.opacity(Metrics.Opacity.earlier) }
                .overlay {
                    Glyph(.lock, size: LaptopPicture.glass.height * scale * 0.5).foregroundStyle(Palette.fg)
                }
        case .unknown, .ask, .leftOff: wallpaper
        case .open:
            wallpaper.overlay {
                if let window {
                    let drawn: CGFloat = 116 * scale / Metrics.Settings.finishWindow.width
                    FinishWindowPicture(window: window, system: system).scaleEffect(drawn)
                        .transition(.opacity.combined(with: .offset(y: Metrics.Spacing.s)))
                }
            }
        }
    }

    private var wallpaper: some View {
        LinearGradient(colors: Palette.wallpaper, startPoint: .topLeading, endPoint: .bottomTrailing)
    }

    private var spoken: String {
        switch state {
        case .open:
            window.map { "Life’s window on your computer: \($0.title) Its button: \($0.button)" } ?? "Your computer"
        case .locked: "Your computer, locked"
        case .noAnswer: "Your computer, not answering"
        case .done: "Your computer, done"
        case .unknown, .ask, .leftOff: "Your computer"
        }
    }
}

/// The Life window itself, at a size its words are set in: the Mac app's, or a browser's on Windows. A computer that
/// hasn't said which it is gets neither's marks.
private struct FinishWindowPicture: View {
    let window: FinishWindow
    let system: ComputerSystem

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            bar
            if window.tab != nil { Glyph(.life, size: Metrics.Settings.finishMark).foregroundStyle(Palette.fg) }
            Text(window.title).font(.settingsFigure).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Text(window.button).font(.rowTitle).foregroundStyle(Palette.on)
                .accessibleLineLimit().minimumScaleFactor(0.7)
                .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
                .background(Palette.fg, in: .capsule)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(Metrics.Spacing.m)
        .frame(width: Metrics.Settings.finishWindow.width, height: Metrics.Settings.finishWindow.height)
        .background(
            Palette.bg,
            in: .rect(
                cornerRadius: system == .windows ? Metrics.Spacing.s : Metrics.Radius.block, style: .continuous)
        )
        .fixedSize()
    }

    /// macOS' three lights on the left, or the browser's tab and Windows' three buttons on the right.
    @ViewBuilder private var bar: some View {
        switch system {
        case .mac:
            HStack(spacing: Metrics.Spacing.xs) {
                ForEach(0..<3, id: \.self) { _ in
                    Circle().fill(Palette.frame)
                        .frame(width: Metrics.Settings.finishDot, height: Metrics.Settings.finishDot)
                }
            }
        case .windows:
            HStack(spacing: Metrics.Spacing.m) {
                Text(window.tab ?? "").font(.line).foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Spacing.xs, style: .continuous))
                Spacer(minLength: 0)
                ForEach(["\u{2212}", "\u{25A1}", "\u{2715}"], id: \.self) {
                    Text($0).font(.line).foregroundStyle(Palette.muted)
                }
            }
        case .unknown: EmptyView()
        }
    }
}

#if DEBUG
    private enum FinishSample {
        static func stage(
            _ step: FinishStep, _ state: FinishStage.State, hasAsked: Bool = true, isRepair: Bool = false,
            didNotHold: Bool = false, isOpening: Bool = false, failure: String? = nil, system: ComputerSystem = .mac,
            use: ScreenUse = .phone
        ) -> some View {
            FinishStageLook(
                stage: FinishStage(
                    step, state: state, hasAsked: hasAsked, isRepair: isRepair, didNotHold: didNotHold,
                    system: system, use: use),
                isOpening: isOpening, failure: failure, act: { /* made up */  }
            )
            .padding(Metrics.gutter)
            .background(Palette.raised)
        }

        static func all(_ step: FinishStep) -> some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xxl) {
                    stage(step, .ask, hasAsked: false)
                    stage(step, .ask, hasAsked: false, isOpening: true)
                    ForEach([FinishStage.State.open, .locked, .noAnswer, .done, .unknown], id: \.self) {
                        stage(step, $0)
                    }
                }
            }
        }
    }

    #Preview("Finish: Never sleep") { FinishSample.all(.neverSleep) }
    #Preview("Finish: Never sleep, dark") { FinishSample.all(.neverSleep).preferredColorScheme(.dark) }
    #Preview("Finish: Sleep as usual, picked there") { FinishSample.stage(.neverSleep, .leftOff) }
    #Preview("Finish: Backup") { FinishSample.all(.backup) }
    #Preview("Finish: the computer’s screen") { FinishSample.all(.screen) }
    #Preview("Finish: Backup on Windows, then a computer not known yet") {
        ScrollView {
            FinishSample.stage(.backup, .open, system: .windows)
            FinishSample.stage(.backup, .open, isRepair: true, system: .windows)
            FinishSample.stage(.backup, .open, system: .unknown)
        }
    }
    #Preview("Finish: Backup on Windows, dark") {
        FinishSample.stage(.backup, .open, system: .windows).preferredColorScheme(.dark)
    }
    #Preview("Finish: text reading on Windows") {
        ScrollView {
            FinishSample.stage(.screen, .ask, hasAsked: false, system: .windows, use: .find)
            FinishSample.stage(.screen, .open, system: .windows, use: .find)
        }
    }
    #Preview("Finish: a stopped backup") {
        ScrollView {
            FinishSample.stage(.backup, .ask, hasAsked: false, isRepair: true)
            FinishSample.stage(.backup, .open, isRepair: true)
            FinishSample.stage(.backup, .ask, hasAsked: false, isRepair: true, didNotHold: true)
        }
    }
    #Preview("Finish: it didn’t open") {
        FinishSample.stage(.neverSleep, .ask, hasAsked: false, failure: "Your computer didn’t answer. Try again.")
    }
    #Preview("Finish: large text") {
        ScrollView { FinishSample.stage(.neverSleep, .open) }.dynamicTypeSize(.accessibility3)
    }
#endif
