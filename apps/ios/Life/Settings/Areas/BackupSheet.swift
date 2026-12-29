import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI
import Upload

/// The computer's backup as Life reads it. When it last ran is in no read the phone has, so no time is shown.
enum ComputerBackup: Hashable, CaseIterable {
    case on, off, notSetUp, waiting, broken, unknown

    init(_ view: SettingsView?) {
        let step = view?.macStep("backup")?.status
        // Before it is set up the setting has no value yet: the step says so.
        if step == .needed || step == .waiting {
            self = step == .needed ? .notSetUp : .waiting
        } else if let setting = view?.setting("backup"), !setting.isUnavailable {
            let listed = view?.setupStep(at: "backup")?.state
            if !setting.value.isOn {
                self = .off
            } else if step == .broken || listed == .broken || view?.isStopped("backup") == true {
                self = .broken
            } else if step == .done && listed == .done {
                self = .on
            } else {
                self = .unknown
            }
        } else {
            self = .unknown
        }
    }

    var needsHim: Bool { [.off, .notSetUp, .broken].contains(self) }

    var words: String {
        switch self {
        case .on: "On"
        case .off: "Off"
        case .notSetUp: "Not set up"
        case .waiting: "Waiting for your computer"
        case .broken: "Stopped working"
        case .unknown: "Unknown"
        }
    }

    /// What it means for his memory, in one sentence.
    var means: String {
        switch self {
        case .on: "An encrypted copy of your memory is made every night."
        case .off: "No new copies are made."
        case .notSetUp, .waiting: "Setup not finished on your computer. No copies are made yet."
        case .broken: "Nothing new is being copied."
        case .unknown: "Life can’t tell whether copies are being made."
        }
    }
}

/// Backup: whether copies are made, the computer's switch, and this phone's own.
struct BackupSheet: View {
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isBackingUp = false
    @State private var failure: String?
    /// The computer's step is open in this sheet, until he taps Done; `asks` when his tap here opened it.
    @State private var finishing: (isShown: Bool, asks: Bool) = (false, false)

    var body: some View {
        let state = ComputerBackup(settings.value)
        BackupContent(
            phone: phone, isBackingUp: isBackingUp, failure: failure,
            backUpPhone: sync.isPaired ? { backUp() } : nil,
            openFull: {
                close()
                door.openSettings(.phone(.phoneBackup), zoom: .system)
            }
        ) {
            if finishing.isShown {
                FinishAtComputer(step: .backup, opensAtOnce: finishing.asks) { finishing = (false, false) }
            } else {
                BackupHead(state: state, reason: settings.value?.setupStep(at: "backup")?.reason) {
                    computer(state)
                    RemindAgain(ids: ["backup"], about: "When backup stops")
                }
            }
        }
        .onChange(of: state, initial: true) { _, now in
            if now == .waiting, !finishing.isShown { finishing = (true, false) }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .task { await settingsActions.refreshSettings() }
    }

    /// The computer's own copy: its switch, or the step that finishes it there.
    @ViewBuilder private func computer(_ state: ComputerBackup) -> some View {
        switch state {
        case .notSetUp, .waiting, .broken:
            SettingsFactRow(title: "Computer", detail: state.words, isFlagged: state.needsHim)
            Button(state == .broken ? "Fix backup" : "Set up backup") { finishing = (true, true) }
                .buttonStyle(.pill(.filled))
                .disabled(reachability.isOutOfReach)
                .accessibilityIdentifier(AID.macStep(FinishStep.backup.rawValue))
            // Broken and on: he can still turn it off.
            if state == .broken, let setting = settings.value?.setting("backup") {
                SettingsLiveSwitch(setting: setting)
            }
        case .on, .off, .unknown:
            if let setting = settings.value?.setting("backup") {
                SettingsLiveSwitch(setting: setting, title: "Computer", detail: state.words)
            } else {
                SettingsFactRow(title: "Computer", detail: state.words)
            }
        }
    }

    private var phone: String {
        guard sync.isPaired else { return PhoneCopy.notPaired }
        guard let backup = sync.backup else { return "Unknown" }
        let waiting =
            backup.packs == 0
            ? nil : backup.packs == 1 ? "1 recording file waiting" : "\(backup.packs) recording files waiting"
        let newest = backup.snapshot.map { "Copied \($0.recordedAt.moment)" } ?? "No copy yet"
        return [newest, waiting].compactMap(\.self).joined(separator: ". ")
    }

    private func backUp() {
        (isBackingUp, failure) = (true, nil)
        Task {
            failure = await sync.backUpNow()
            isBackingUp = false
        }
    }
}

/// The computer's copy: whether the drive is joined to it, and what that means for his memory.
private struct BackupHead<Computer: View>: View {
    let state: ComputerBackup
    /// What is wrong and what to do there, when Life knows.
    var reason: String?
    @ViewBuilder let computer: Computer

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            BrokenLinkPicture(isJoined: state == .on) {
                LaptopPicture(screen: .memory).frame(width: Metrics.Settings.linkedLaptop)
            } end: {
                DrivePicture(isBackingUp: state == .on).frame(height: Metrics.Settings.linkedThing)
            }
            Text("Backup").font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            Text(state == .on ? state.means : reason ?? state.means).font(.titleLight).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            computer
        }
    }
}

/// The computer's part, then this phone's own copy, always there.
private struct BackupContent<Computer: View>: View {
    let phone: String
    var isBackingUp = false
    var failure: String?
    /// Nil: this phone has nowhere to send its copy.
    var backUpPhone: (() -> Void)?
    let openFull: () -> Void
    @ViewBuilder let computer: Computer

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            computer
            BackupKeyRows()
            // Only the iPhone holds recordings.
            if PhoneServices.permissions.contains(.bluetooth) {
                SettingsFactRow(title: "This phone", detail: phone) {
                    if let backUpPhone {
                        GlassKey(
                            title: isBackingUp ? "Backing up" : "Back up now", isDisabled: isBackingUp,
                            action: backUpPhone)
                    }
                }
                SettingsFailure(text: failure)
                SettingsRowButton(
                    title: "Export and restore", detail: "A full copy of this phone’s recordings", open: openFull)
            }
        }
    }
}

#if DEBUG
    #Preview("Backup: each state") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xxl) {
                ForEach(ComputerBackup.allCases, id: \.self) { state in
                    BackupContent(
                        phone: state == .unknown ? "Unknown" : "Copied 07:15. 12 recording files waiting",
                        failure: state == .broken ? "Connect to Wi-Fi or a charger, then try again." : nil,
                        backUpPhone: { /* made up */  }, openFull: { /* made up */  }
                    ) {
                        if state == .waiting {
                            FinishStageLook(
                                stage: FinishStage(.backup, state: .open, hasAsked: true), act: { /* made up */  })
                        } else {
                            BackupHead(state: state) {
                                SettingsSwitchLine(title: "Computer", detail: state.words, isOn: state == .on) {
                                    _ in /* made up */
                                }
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.sheet)
    }
#endif
