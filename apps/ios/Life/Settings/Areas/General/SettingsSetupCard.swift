import LifeNavigation
import LifeSettingsMeta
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
    @State private var zoomScope = UUID()

    var body: some View {
        let ringSource = zoomID(zoomScope, "setupRing")
        let continueSource = zoomID(zoomScope, "setupContinue")
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            HStack(alignment: .top, spacing: Metrics.Spacing.l) {
                Button {
                    door.openSettings(.computerSetup, zoom: .from(ringSource))
                } label: {
                    SetupRing(setup: setup, size: Metrics.Settings.setupRing, showsCount: true).contentShape(.circle)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
                .pageZoomSource(ringSource)
                .accessibilityLabel("\(setup.checklistWords). See all steps")
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("Finish your setup").font(.rowTitle).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                    let line = [setup.checklistWords + ".", setup.nextWords].compactMap(\.self).joined(separator: " ")
                    Text(line).font(.body15).foregroundStyle(Palette.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: Metrics.Settings.setupRing, alignment: .leading)
                PutAwayButton(
                    id: AID.settingsSetupAway, reminder: SettingsReminders.setup, title: "Finish your setup",
                    home: "Computer setup")
            }
            Button(setup.done == 0 ? "Start" : "Continue") {
                if let landing = setup.next?.landing {
                    door.open(landing, isRepair: false, zoom: .from(continueSource))
                }
            }
            .buttonStyle(.pill(.filled, size: .row))
            .pageZoomSource(continueSource)
            .accessibilityIdentifier(AID.settingsSetupContinue)
        }
        .settingsCard("Finish your setup, \(setup.checklistWords)", id: AID.settingsSetup)
    }
}

/// One waiting thing's mark: a messaging app's own, else a glyph on a quiet tile.
private struct WaitingMark: View {
    let alert: SettingsAlert
    let size: CGFloat

    var body: some View {
        if case .signedOut(let source, let name, _) = alert {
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
        case .leftTyped, .outOfReach, .unknownPhone, .stepStopped, .signedOut: .computer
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
    @Environment(ReadStore<SettingsView>.self) private var settings
    @AppStorage(SettingsRepairs.key) private var repairs = SettingsRepairs()
    @State private var zoomScope = UUID()

    var body: some View {
        let count = alerts.count + (setup == nil ? 0 : 1)
        let rowSource = zoomID(zoomScope, "waitingRow")
        if count > 0 {
            Button {
                if count > 1 {
                    door.open(.settings(.waiting), zoom: .from(rowSource))
                } else if let alert = alerts.first {
                    door.fix(alert, in: $repairs, zoom: .from(rowSource))
                } else if let landing = setup?.next?.landing {
                    door.open(landing, isRepair: false, zoom: .from(rowSource))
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
            .pageZoomSource(rowSource)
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
        count > 1
            ? "\(count) more waiting"
            : alerts.first?.words(backup: settings.value?.backupStep, pendant: CaptureStore.pairedKind).title
                ?? "Finish your setup"
    }

    private func detail(_ count: Int) -> String {
        guard count > 1 else { return alerts.isEmpty ? setup?.checklistWords ?? "" : "Waiting too" }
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
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(ReadStore<SettingsView>.self) private var settings
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @AppStorage(SettingsRepairs.key) private var repairs = SettingsRepairs()

    var body: some View {
        let needs = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: reminders)
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ForEach(needs.alerts) { alert in
                let words = alert.words(
                    didNotHold: repairs.didNotHold(alert, now: .now),
                    backup: settings.value?.backupStep, pendant: CaptureStore.pairedKind)
                row(words.title, words.line, id: alert.id) {
                    WaitingMark(alert: alert, size: Metrics.Settings.waitingIcon)
                } open: {
                    door.fix(alert, in: $repairs, zoom: .system)
                }
            }
            if let setup = needs.setup, let landing = setup.next?.landing {
                row(
                    "Finish your setup",
                    [setup.checklistWords + ".", setup.nextWords].compactMap(\.self).joined(separator: " "),
                    id: SettingsReminders.setup
                ) {
                    SetupRing(setup: setup, size: Metrics.Settings.waitingIcon)
                } open: {
                    door.open(landing, isRepair: false, zoom: .system)
                }
            }
        }
        .sheetScroll { SheetHeader(title: needs.isEmpty ? "Nothing is waiting" : "Waiting for you", close: close) }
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

/// One computer step, in every state its computer can be in, and "I don't need this" while it is still his to choose. A
/// fix that didn't hold can be reported from here.
struct SetupStepSheet: View {
    let opening: OutsideThread.SetupStepOpening
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let isDone = view?.macStep(opening.id)?.status == .done && view?.isStopped(opening.id) != true
        VStack(spacing: Metrics.Spacing.s) {
            if let step = FinishStep(rawValue: opening.id) {
                FinishAtComputer(step: step, didNotHold: opening.didNotHold, onDone: close)
            } else {
                ComputerStepView(
                    id: opening.id, isRepair: opening.isRepair, asksAgain: opening.asksAgain,
                    didNotHold: opening.didNotHold, googleAddress: opening.googleAddress,
                    automationTarget: opening.automationTarget,
                    isForDraft: opening.isForDraft, onDone: close)
            }
            if opening.didNotHold, !isDone {
                Button("Send a problem report") {
                    close()
                    door.open(.settings(.ask(.problemReport)), zoom: .system)
                }
                .buttonStyle(.pill(.quiet))
            }
            if !opening.isRepair, opening.googleAddress == nil, opening.automationTarget == nil {
                SkipSetupStep(place: .computerStep(opening.id), onSkip: close)
            }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
    }
}

/// A computer step that has no stage of its own: open it there, and follow it until it is done.
struct ComputerStepView: View {
    let id: String
    let isRepair: Bool
    var asksAgain = false
    /// His tap that led here already asked for the window.
    var opensAtOnce = false
    /// It is back within a week of its last fix.
    var didNotHold = false
    /// From Google accounts: the account to sign in to again, empty for one more.
    var googleAddress: String?
    /// From a draft macOS refused to send: the app Life must be allowed to use (`ComputerStepStage.allowing`).
    var automationTarget: AnswerResult.AutomationTarget?
    /// From a refused mail's draft, which goes from `googleAddress` (`DraftSignIn`).
    var isForDraft = false
    let onDone: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.dayPresence) private var presence
    @State private var last: ComputerStepStage?
    @State private var isOpening = false
    @State private var failure: String?
    /// He, or a computer that can't hand it to this phone, chose the computer's own window for a sign-in.
    @State private var isAtComputer = false
    @State private var isSigningIn = false
    /// The draft's sign-in once its window opened there.
    @State private var opened: DraftSignIn?
    /// This page opened the window there.
    @State private var hasOpened = false

    private var draftSignIn: DraftSignIn? {
        opened ?? (isForDraft ? googleAddress.map { DraftSignIn(address: $0) } : nil)
    }

    var body: some View {
        let now =
            automationTarget.map {
                ComputerStepStage.allowing(
                    $0, view: settings.value, hasOpened: hasOpened, isOutOfReach: reachability.isOutOfReach)
            }
            ?? draftSignIn?.stage(settings.value, isOutOfReach: reachability.isOutOfReach)
            ?? ComputerStepStage(
                id, view: settings.value, isRepair: isRepair, asksAgain: asksAgain, didNotHold: didNotHold,
                isOutOfReach: reachability.isOutOfReach)
        // Its page of the phone's setup is leaving: it goes as it was.
        let stage = presence.isShown ? now : last ?? now
        // While its sheet is up the page stays, whatever a read says of the step.
        // For a draft this phone's sign-in comes first, whatever window an earlier tap left open there.
        let canStart = draftSignIn == nil ? stage.state == .ask : stage.state != .noAnswer
        let isHere = !isAtComputer && ComputerSignInOffer.steps.contains(id) && (canStart || isSigningIn)
        Group {
            if isHere {
                PhoneSignIn(
                    stage: stage, step: id, opensAtOnce: opensAtOnce, googleAddress: googleAddress,
                    isSigningIn: $isSigningIn,
                    atComputer: { opens in
                        isAtComputer = true
                        if opens { open() }
                    }, onDone: onDone)
            } else {
                ComputerStepLook(
                    stage: stage, isOpening: isOpening, failure: stage.state == .noAnswer ? nil : failure,
                    goBack: onDone
                ) {
                    if stage.state == .done, stage.back == nil { onDone() } else { open() }
                }
            }
        }
        .onChange(of: now, initial: true) { if presence.isShown { last = now } }
        .onChange(of: now.state) { _, now in
            failure = nil
            if now == .done { Haptics.play(.success) }
        }
        .task { if opensAtOnce, stage.state == .ask, !ComputerSignInOffer.steps.contains(id) { open() } }
        .task(id: isFollowed(stage)) { if isFollowed(stage) { await follow() } }
    }

    /// An open Automation page says nothing more to any read: only its lock, or a computer out of reach, can change.
    private func isFollowed(_ stage: ComputerStepStage) -> Bool {
        stage.state.isWaiting && (automationTarget == nil || stage.state != .open)
    }

    /// Reads the step again until it no longer waits, which ends the task: close together while he is likely at the
    /// computer, then slower, as Life itself waits an hour there.
    private func follow() async {
        for look in 0..<336 {
            do { try await Task.sleep(for: .seconds(look < 120 ? 3 : 15)) } catch { return }
            _ = await settingsActions.rereadSettings()
        }
    }

    private func open() {
        guard !isOpening else { return }
        (isOpening, failure) = (true, nil)
        Task {
            // Back on the network since: only a read says so.
            var isFresh = false
            if reachability.isOutOfReach || draftSignIn != nil { isFresh = await settingsActions.rereadSettings() }
            let before = isFresh ? settings.value : nil
            failure = await settingsActions.openMacSetupStep(id)
            if failure == nil { hasOpened = true }
            if failure == nil, var signIn = draftSignIn {
                signIn.opened(after: before)
                opened = signIn
            }
            isOpening = false
        }
    }
}

struct ComputerStepLook: View {
    let stage: ComputerStepStage
    var isOpening = false
    var failure: String?
    var goBack: () -> Void = {}
    let act: () -> Void
    @Environment(\.isSetupDay) private var isSetupDay

    var body: some View {
        let button = stage.button(isOpening: isOpening)
        // With a way back, both buttons keep their places in every state; only which one leads changes.
        let back = stage.back
        let isOpenNext = stage.state == .ask || stage.state == .noAnswer
        SetupStage(
            title: isSetupDay && stage.state == .ask ? "Finish at your computer" : stage.title, lead: stage.lead,
            lines: stage.lines, failure: failure,
            button: back ?? button, isMain: back == nil ? ![.open, .locked].contains(stage.state) : !isOpenNext,
            isBusy: back == nil && isOpening, id: AID.finishAct, act: back == nil ? act : goBack,
            others: back == nil
                ? []
                : [button].compactMap(\.self).map {
                    SetupChoice(words: $0, isMain: isOpenNext, isBusy: isOpening, act: act)
                }
        ) {
            LaptopPicture(screen: stage.state == .noAnswer ? .dark : stage.state == .locked ? .locked : .life)
                .frame(maxWidth: Metrics.Settings.finishLaptop)
                .accessibilityHidden(true)
        }
        .motion(Motion.standard, value: stage)
    }
}
