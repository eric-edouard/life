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
    /// The page around it is already asking the computer.
    let isBusy: Bool
    let onDone: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates
    @State private var isOpening = false
    @State private var failure: String?
    /// How many times the window opened from here: each one starts the reading over.
    @State private var opened = 0
    /// His tap opened it: an older computer can say "needed" for a while still.
    @State private var hasOpened = false

    /// Close together while he is likely at the computer, then slower: an hour in all, as long as Life waits there.
    private static let soon = (looks: 120, gap: Duration.seconds(3))
    private static let later = (looks: 216, gap: Duration.seconds(15))

    init(step: FinishStep, opensAtOnce: Bool = false, isBusy: Bool = false, onDone: @escaping () -> Void) {
        (self.step, self.opensAtOnce, self.isBusy, self.onDone) = (step, opensAtOnce, isBusy, onDone)
    }

    var body: some View {
        let unlock = UnlockState.now(settings.value)
        let stage = FinishStage(
            step, view: settings.value, unlock: unlock, isOutOfReach: life.isOutOfReach,
            system: ComputerSystem(hostUpdates.platform))
        let isWatching = scenePhase == .active && (stage.state.isWaiting || hasOpened && stage.state == .ask)
        FinishStageLook(
            stage: stage, isOpening: isOpening || isBusy, failure: stage.state == .noAnswer ? nil : failure
        ) { if [.done, .leftOff].contains(stage.state) { onDone() } else { open() } }
        .onChange(of: stage.state) { _, now in
            failure = nil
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
            _ = await life.rereadUnlock()
        }
    }

    private func open() {
        guard !isOpening, !isBusy else { return }
        (isOpening, failure) = (true, nil)
        Task {
            // Back on the network since: only a read says so.
            if life.isOutOfReach { _ = await life.rereadUnlock() }
            failure = await askTheComputer()
            hasOpened = failure == nil
            opened += 1
            isOpening = false
        }
    }

    /// Nil when the window opened there, or nothing was left to do.
    private func askTheComputer() async -> String? {
        if step == .unlock { return await life.setUpUnlock(again: false) }
        if step == .screen, let setting = settings.value?.setting(SettingsMap.screenOnPhone), !setting.value.isOn {
            if let why = await life.changeSetting(setting, to: .bool(true), confirmed: false).refusal { return why }
            if settings.value?.macStep(step.rawValue)?.status == .done { return nil }
        }
        return await life.openMacSetupStep(step.rawValue)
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
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        Button(isWaiting ? "Waiting for your computer" : title) {
            if let step = FinishStep(rawValue: step) { door?.open(.finishAtComputer(step)) }
        }
        .buttonStyle(.pill(isWaiting ? .quiet : kind))
        .disabled(life.isOutOfReach)
        .accessibilityIdentifier(AID.macStep(step))
    }
}

/// How the stage looks, whatever it finishes.
struct FinishStageLook: View {
    let stage: FinishStage
    var isOpening = false
    var failure: String?
    let act: () -> Void

    var body: some View {
        SetupStage(
            title: stage.title, lead: stage.lead, code: stage.codeToCheck, lines: stage.lines, failure: failure,
            button: stage.button(isOpening: isOpening),
            isMain: ![.open, .check, .locked].contains(stage.state), isBusy: isOpening, id: AID.finishAct, act: act
        ) {
            FinishPicture(state: stage.state, window: stage.window, code: stage.codeToCheck, system: stage.system)
                .frame(maxWidth: Metrics.Settings.finishLaptop)
        }
        .motion(Motion.standard, value: stage)
    }
}

/// A setup's one stage: its picture, what it is, its steps and one button.
struct SetupStage<Picture: View>: View {
    let title: String
    let lead: String
    /// To compare with the computer's, digit by digit.
    var code: String?
    var lines: [FinishLine] = []
    var failure: String?
    let button: String?
    var isMain = true
    var isBusy = false
    var isDisabled = false
    let id: String
    let act: () -> Void
    @ViewBuilder let picture: Picture

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            picture
            VStack(spacing: Metrics.Spacing.s) {
                Text(title).font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                Text(lead).font(.titleLight).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            if let code {
                Text(code).font(.settingsState).monospacedDigit().foregroundStyle(Palette.fg)
                    .accessibleLineLimit().minimumScaleFactor(0.5).speechSpellsOutCharacters()
            }
            if !lines.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ForEach(lines, id: \.words) { FinishLineRow(line: $0) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            SettingsFailure(text: failure).frame(maxWidth: .infinity, alignment: .leading)
            if let button {
                Button(button, action: act)
                    .buttonStyle(.pill(isMain ? .filled : .quiet, isBusy: isBusy))
                    .disabled(isDisabled || isBusy)
                    .accessibilityIdentifier(id)
            }
        }
        .frame(maxWidth: .infinity)
    }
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
                    Text(note).font(.line).foregroundStyle(line.mark == .failed ? Palette.flag : Palette.muted)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(minHeight: Metrics.Settings.stepRow, alignment: .top)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line.words)
        .accessibilityValue([spoken, said].compactMap(\.self).joined(separator: ". "))
    }

    /// A code read out digit by digit.
    private var said: String? { line.note?.map { $0.isNumber ? "\($0) " : "\($0)" }.joined() }

    @ViewBuilder private var dot: some View {
        switch line.mark {
        case .done: Glyph(.tick, size: mark * 0.8).foregroundStyle(Palette.ok)
        case .now: Circle().fill(Palette.fg)
        case .next: Circle().fill(Palette.tint)
        case .failed:
            Circle().fill(Palette.flag).overlay { Glyph(.close, size: mark * 0.6).foregroundStyle(Palette.on) }
        }
    }

    private var spoken: String {
        switch line.mark {
        case .done: "Done"
        case .now: "Now"
        case .next: "Next"
        case .failed: "Didn’t finish"
        }
    }
}

/// His computer with the Life window on it, or why it can't be seen. The window is drawn as the real one is laid out:
/// its question on the left at the top, its answer at the right of its foot.
struct FinishPicture: View {
    let state: FinishStage.State
    let window: FinishWindow?
    var code: String?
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
        case .check:
            wallpaper.overlay {
                FinishPromptPicture(code: code ?? "").scaleEffect(scale)
                    .transition(.opacity.combined(with: .offset(y: Metrics.Spacing.s)))
            }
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
        case .check: "Your computer asks for its password"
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
                ForEach(["minus", "square", "xmark"], id: \.self) {
                    Image(systemName: $0).font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
                }
            }
        case .unknown: EmptyView()
        }
    }
}

/// macOS' own password prompt: the code to compare and its field, in the laptop's own points.
private struct FinishPromptPicture: View {
    let code: String
    private typealias Size = Metrics.Settings

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Text(code).font(.rowTitle).monospacedDigit().foregroundStyle(Palette.fg)
            HStack(spacing: Metrics.Spacing.xs) {
                ForEach(0..<3, id: \.self) { _ in
                    Circle().fill(Palette.fg).frame(width: Size.finishDot, height: Size.finishDot)
                }
            }
            .padding(.horizontal, Metrics.Spacing.s)
            .frame(width: Size.finishField.width, height: Size.finishField.height, alignment: .leading)
            .background(Palette.tint, in: .rect(cornerRadius: Size.finishDot, style: .continuous))
        }
        .frame(width: Size.finishPrompt.width, height: Size.finishPrompt.height)
        .background(Palette.bg, in: .rect(cornerRadius: Metrics.Radius.control, style: .continuous))
        .fixedSize()
    }
}

#if DEBUG
    private enum FinishSample {
        static func stage(
            _ step: FinishStep, _ state: FinishStage.State, hasAsked: Bool = true, isRepair: Bool = false,
            isOpening: Bool = false, failure: String? = nil, system: ComputerSystem = .mac
        ) -> some View {
            FinishStageLook(
                stage: FinishStage(
                    step, state: state, hasAsked: hasAsked, isRepair: isRepair,
                    code: step == .unlock && hasAsked ? "4821-77" : nil, system: system),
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

    #Preview("Finish: Unlock") { FinishSample.all(.unlock) }
    #Preview("Finish: Unlock, dark") { FinishSample.all(.unlock).preferredColorScheme(.dark) }
    #Preview("Finish: Check the code") { FinishSample.stage(.unlock, .check) }
    #Preview("Finish: Check the code, dark") { FinishSample.stage(.unlock, .check).preferredColorScheme(.dark) }
    #Preview("Finish: Check the code, large text") {
        ScrollView { FinishSample.stage(.unlock, .check) }.dynamicTypeSize(.accessibility3)
    }
    #Preview("Finish: Never sleep") { FinishSample.all(.neverSleep) }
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
    #Preview("Finish: a stopped backup") {
        ScrollView {
            FinishSample.stage(.backup, .ask, hasAsked: false, isRepair: true)
            FinishSample.stage(.backup, .open, isRepair: true)
        }
    }
    #Preview("Finish: it didn’t open") {
        FinishSample.stage(.neverSleep, .ask, hasAsked: false, failure: "Your computer didn’t answer. Try again.")
    }
    #Preview("Finish: large text") {
        ScrollView { FinishSample.stage(.unlock, .open) }.dynamicTypeSize(.accessibility3)
    }
#endif
