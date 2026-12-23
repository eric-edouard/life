import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Setup's steps as ticks around how many are left: what is done in ink, the rest quiet.
struct SetupRing: View {
    let setup: SetupProgress
    let size: CGFloat
    /// The number inside, on the card only.
    var showsCount = false

    var body: some View {
        Canvas { context, box in
            let total: Int = max(1, setup.total)
            let unit: CGFloat = box.width / 72
            let width: CGFloat = min(5, 150 / CGFloat(total)) * unit
            let length: CGFloat = (showsCount ? 10 : 14) * unit
            let tick = Path(
                roundedRect: CGRect(x: -width / 2, y: -35 * unit, width: width, height: length),
                cornerRadius: width / 2, style: .continuous)
            context.translateBy(x: box.width / 2, y: box.height / 2)
            for index in 0..<total {
                context.fill(tick, with: .color(index < setup.done ? Palette.fg : Palette.frame))
                context.rotate(by: .degrees(360 / Double(total)))
            }
        }
        .frame(width: size, height: size)
        .overlay {
            if showsCount {
                VStack(spacing: Metrics.Spacing.zero) {
                    Text(verbatim: "\(setup.left.count)").font(.settingsFigure).foregroundStyle(Palette.fg)
                    Text("left").font(.meta).foregroundStyle(Palette.muted)
                }
                // A picture of fixed size; the card says it in words too.
                .dynamicTypeSize(.large)
            }
        }
    }
}

/// "Finish your setup": how much is left, what the next step gives him, and the way straight to it. Calm: nothing broke.
struct SettingsSetupCard: View {
    let setup: SetupProgress
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(Toasts.self) private var toasts
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            HStack(alignment: .top, spacing: Metrics.Spacing.l) {
                Button {
                    door.openSettings(.computerSetup)
                } label: {
                    SetupRing(setup: setup, size: Metrics.Settings.setupRing, showsCount: true).contentShape(.circle)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
                .accessibilityLabel("\(setup.words). See all steps")
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("Finish your setup").font(.rowTitle).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                    if let next = setup.nextWords { Text(next).font(.body15).foregroundStyle(Palette.muted) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: Metrics.Settings.setupRing, alignment: .leading)
                PutAwayButton(id: AID.settingsSetupAway) {
                    door.putAway(
                        SettingsReminders.setup, title: "Finish your setup", home: "Computer setup", in: $reminders,
                        toasts: toasts)
                }
            }
            Button(setup.done == 0 ? "Start" : "Continue") {
                if let next = setup.next { door.open(next.landing, isRepair: false) }
            }
            .buttonStyle(.pill(.filled, size: .row))
            .accessibilityIdentifier(AID.settingsSetupContinue)
        }
        .settingsCard("Finish your setup, \(setup.words)", id: AID.settingsSetup)
    }
}

/// One waiting thing's mark: a messaging app's own, else a glyph on a quiet tile.
private struct WaitingMark: View {
    let alert: SettingsAlert
    let size: CGFloat

    var body: some View {
        if case .signedOut(let source, let name) = alert {
            ProductTile(product: KnownProduct(id: source), name: name, size: size)
        } else {
            Glyph(mark, size: size * 0.55).foregroundStyle(Palette.fg)
                .frame(width: size, height: size)
                .background(Palette.tint, in: .rect(cornerRadius: size * 0.32, style: .continuous))
                .accessibilityHidden(true)
        }
    }

    private var mark: Glyph.Mark {
        switch alert {
        case .offline: .offline
        case .outOfReach, .stepStopped, .signedOut: .computer
        case .memoryAIStopped: .sparkle
        case .accessGone: .lock
        case .backupStopped: .archive
        case .pendantFull: .pendant
        }
    }
}

/// What waits behind the first card, on one quiet line: a list when several, its own fix when one.
struct SettingsRestRow: View {
    let alerts: [SettingsAlert]
    let setup: SetupProgress?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let count = alerts.count + (setup == nil ? 0 : 1)
        if count > 0 {
            Button {
                if count > 1 {
                    door.open(.settingsWaiting)
                } else if let alert = alerts.first {
                    door.open(alert.fix.landing, isRepair: true)
                } else if let next = setup?.next {
                    door.open(next.landing, isRepair: false)
                }
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    marks
                    SettingsRowWords(title: title(count), detail: detail(count), isFlagged: false)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    RowValue()
                }
                .padding(.leading, Metrics.Spacing.l)
                .frame(minHeight: Metrics.Settings.waiting)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(AID.settingsWaiting)
        }
    }

    /// Three at most, each cut out of the one before it.
    private var marks: some View {
        let size = Metrics.Settings.waitingTile
        let cut = Metrics.Settings.waitingCut
        return HStack(spacing: -Metrics.Settings.waitingOverlap - cut * 2) {
            ForEach(alerts.prefix(3)) { alert in
                WaitingMark(alert: alert, size: size).padding(cut)
                    .background(Palette.bg, in: .rect(cornerRadius: size * 0.32 + cut, style: .continuous))
            }
            if let setup, alerts.count < 3 {
                SetupRing(setup: setup, size: size).padding(cut).background(Palette.bg, in: .circle)
            }
        }
        .accessibilityHidden(true)
    }

    private func title(_ count: Int) -> String {
        count > 1 ? "\(count) more waiting" : alerts.first?.words().title ?? "Finish your setup"
    }

    private func detail(_ count: Int) -> String {
        guard count > 1 else { return alerts.isEmpty ? setup?.words ?? "" : "Waiting too" }
        return (alerts.enumerated().map { $0 == 0 ? $1.name : $1.nameInside } + (setup == nil ? [] : ["setup"]))
            .joined(separator: ", ")
    }
}

/// "Waiting for you": everything at once, each row straight to its fix.
struct SettingsWaitingSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @Environment(OutsideThreadDoor.self) private var door
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()

    var body: some View {
        let needs = SettingsNeeds.now(life: life, capture: capture, reminders: reminders)
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ForEach(needs.alerts) { alert in
                row(alert.words().title, alert.words().line, id: alert.id) {
                    WaitingMark(alert: alert, size: Metrics.Settings.waitingIcon)
                } open: {
                    door.open(alert.fix.landing, isRepair: true)
                }
            }
            if let setup = needs.setup, let next = setup.next {
                row(
                    "Finish your setup",
                    [setup.words + ".", setup.nextWords].compactMap(\.self).joined(separator: " "),
                    id: SettingsReminders.setup
                ) {
                    SetupRing(setup: setup, size: Metrics.Settings.waitingIcon)
                } open: {
                    door.open(next.landing, isRepair: false)
                }
            }
        }
        .sheetScroll { SheetHeader(title: needs.isEmpty ? "All good" : "Waiting for you", close: close) }
        .fittedSheet()
    }

    private func row<Mark: View>(
        _ title: String, _ line: String, id: String, @ViewBuilder mark: () -> Mark, open: @escaping () -> Void
    ) -> some View {
        Button {
            close()
            open()
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                mark().accessibilityHidden(true)
                SettingsRowWords(title: title, detail: line, isFlagged: false).frame(
                    maxWidth: .infinity, alignment: .leading)
                RowValue()
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.waitingRow)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AID.settingsWaitingRow(id))
    }
}

/// One computer step, in every state its computer can be in, and "I don't need this" while it is still his to choose.
struct SetupStepSheet: View {
    let opening: OutsideThread.SetupStepOpening
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isLeaving = false
    @State private var failure: String?

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if let step = FinishStep(rawValue: opening.id) {
                FinishAtComputer(step: step, onDone: close)
            } else {
                ComputerStepView(id: opening.id, isRepair: opening.isRepair, onDone: close)
            }
            if let step = skippable, let wayOut = step.wayOut {
                Button("I don’t need this") { ask(step, wayOut) }
                    .buttonStyle(.pill(.quiet, isBusy: isLeaving))
                    .disabled(isLeaving || life.isOutOfReach)
                    .accessibilityIdentifier(AID.settingsSetupSkip)
                SettingsFailure(text: failure)
            }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
    }

    /// Only before its window opens there, and only for what was never set up.
    private var skippable: SetupStep? {
        guard !opening.isRepair, settings.value?.macStep(opening.id)?.status == .needed else { return nil }
        return SetupProgress.now(in: settings.value, integrations: integrations.value, alerts: [])?
            .left.first { $0.id == opening.id }
    }

    private func ask(_ step: SetupStep, _ wayOut: SetupStep.WayOut) {
        switch wayOut {
        case .stopUsing(let source):
            let name = integrations.value?.all.first { $0.id == step.id }?.name ?? step.name
            door.confirmStopUsing(name) { leave(.source(source, name: name)) }
        case .turnOff where step.id == FinishStep.backup.rawValue:
            door.confirmNoBackup(isStopped: false) { leave(.backup(isStopped: false)) }
        case .turnOff(let keys): leave(.step(step, switches: keys))
        }
    }

    private func leave(_ what: LeftOut) {
        (isLeaving, failure) = (true, nil)
        Task {
            failure = await life.leaveOut(what)
            isLeaving = false
            if failure == nil { close() }
        }
    }
}

/// A computer step that has no stage of its own: open it there, and follow it until it is done.
private struct ComputerStepView: View {
    let id: String
    let isRepair: Bool
    let onDone: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var isOpening = false
    @State private var failure: String?

    var body: some View {
        let stage = ComputerStepStage(
            id, view: settings.value, isRepair: isRepair, isOutOfReach: life.isOutOfReach)
        ComputerStepLook(stage: stage, isOpening: isOpening, failure: stage.state == .noAnswer ? nil : failure) {
            if stage.state == .done { onDone() } else { open() }
        }
        .onChange(of: stage.state) { _, now in
            failure = nil
            if now == .done { Haptics.play(.success) }
        }
        .task(id: stage.state.isWaiting) {
            // Close together while he is likely at the computer, then slower: Life itself waits an hour there.
            for look in 0..<336 where stage.state.isWaiting {
                do { try await Task.sleep(for: .seconds(look < 120 ? 3 : 15)) } catch { return }
                _ = await life.rereadSettings()
            }
        }
    }

    private func open() {
        guard !isOpening else { return }
        (isOpening, failure) = (true, nil)
        Task {
            // Back on the network since: only a read says so.
            if life.isOutOfReach { _ = await life.rereadSettings() }
            failure = await life.openMacSetupStep(id)
            isOpening = false
        }
    }
}

struct ComputerStepLook: View {
    let stage: ComputerStepStage
    var isOpening = false
    var failure: String?
    let act: () -> Void

    var body: some View {
        SetupStage(
            title: stage.title, lead: stage.lead, lines: stage.lines, failure: failure,
            button: stage.button(isOpening: isOpening), isMain: ![.open, .locked].contains(stage.state),
            isBusy: isOpening, id: AID.finishAct, act: act
        ) {
            LaptopPicture(screen: stage.state == .noAnswer ? .dark : stage.state == .locked ? .locked : .life)
                .frame(maxWidth: Metrics.Settings.finishLaptop)
                .accessibilityHidden(true)
        }
        .motion(Motion.standard, value: stage)
    }
}

/// "Try again": the computer asked at once, then what to look at there.
struct ReachSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @State private var isTrying = true
    @State private var tries = 0

    var body: some View {
        let state: ReachLook.State =
            isTrying ? .trying : !life.isOutOfReach ? .connected : life.isOffline ? .phoneOffline : .noAnswer
        ReachLook(state: state, isAgain: tries > 1) { if state == .connected { close() } else { isTrying = true } }
            .sheetScroll { SheetHeader(close: close) }
            .fittedSheet()
            .task(id: isTrying) {
                guard isTrying else { return }
                await life.refresh()
                guard !Task.isCancelled else { return }
                tries += 1
                isTrying = false
            }
            .onChange(of: life.isOutOfReach) { _, isOut in if !isOut { isTrying = false } }
    }
}

struct ReachLook: View {
    enum State { case trying, noAnswer, phoneOffline, connected }

    let state: State
    /// It was asked twice already: one more thing to do there.
    var isAgain = false
    let act: () -> Void

    var body: some View {
        SetupStage(
            title: title, lead: lead, button: button, isBusy: state == .trying, id: AID.settingsReach, act: act
        ) {
            VStack(spacing: Metrics.Spacing.xl) {
                LaptopPicture(screen: state == .connected ? .life : .dark)
                    .frame(maxWidth: Metrics.Settings.finishLaptop)
                    .accessibilityHidden(true)
                if state == .noAnswer {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        check(.moon, "Is it awake?", "Open its lid, or press a key.")
                        check(.computer, "Is it online?", "Open any web page on it.")
                        check(.life, "Is Life open there?", "Open Life like any other app.")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .motion(Motion.standard, value: state)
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
        case .phoneOffline: "This iPhone is offline"
        case .connected: "Connected again"
        }
    }

    private var lead: String {
        switch state {
        case .trying: "This takes a few seconds."
        case .noAnswer: isAgain ? "Restart the computer, then open Life there." : "Check these at your computer."
        case .phoneOffline: "Turn off Airplane Mode, or join a Wi-Fi network."
        case .connected: "Life can reach your computer."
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
