import LifeSettingsMeta
import Foundation
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import Upload

/// The computer's backup as Life reads it. When it last ran is in no read the phone has, so no time is shown.
enum ComputerBackup: Hashable, CaseIterable {
    case on, off, notSetUp, waiting, broken, unknown

    init(_ view: SettingsView?, isKeyUnsaved: Bool = false) {
        if isKeyUnsaved {
            self = .waiting
            return
        }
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
        case .on: "An encrypted copy of your memory is made while your computer is awake."
        case .off: "No new copies are made."
        case .notSetUp, .waiting: "Setup not finished on your computer. No copies are made yet."
        case .broken: "Nothing new is being copied."
        case .unknown: "Life can’t tell whether copies are being made."
        }
    }
}

/// Backup: whether copies are made, voluntary phone setup on iPhone, computer repair / Catalyst fallback, and this phone's own.
struct BackupSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isBackingUp = false
    @State private var failure: String?
    /// The computer's step is open in this sheet, until he taps Done; `asks` when his tap here opened it.
    @State private var finishing: (isShown: Bool, asks: Bool) = (false, false)
    /// Phone-only voluntary host backup offer (`GET /backup`). Nil on Mac Catalyst or when unavailable.
    @State private var hostOffer: HostBackup?
    @State private var selectedFolderPath: String?
    @State private var isKeepingHostKey = false
    @State private var hostKeyKept = false
    @State private var pendingConfirm: (keyId: String, generation: Int?)?
    @State private var hostFailure: String?
    @State private var keyRowsRefresh = 0

    private var selectedFolder: HostBackup.Folder? {
        hostOffer?.folders.first { $0.path == selectedFolderPath } ?? hostOffer?.folders.first
    }

    var body: some View {
        let state = ComputerBackup(
            settings.value, isKeyUnsaved: hostOffer?.isKeyUnsaved == true || pendingConfirm != nil)
        let reachNotice: String? =
            if !finishing.isShown, let why = reachability.whyOutOfReach {
                settings.value != nil ? "Last known, from before the connection was lost. \(why)" : why
            } else {
                nil
            }
        BackupContent(
            phone: phone, isBackingUp: isBackingUp, failure: failure, keyRowsRefresh: keyRowsRefresh,
            reachNotice: reachNotice,
            backUpPhone: sync.isPaired ? { backUp() } : nil,
            openFull: {
                close()
                door.openSettings(.phone(.phoneBackup), zoom: .system)
            }
        ) {
            if finishing.isShown {
                FinishAtComputer(step: .backup, opensAtOnce: finishing.asks) { finishedAtComputer() }
            } else {
                BackupHead(state: state, reason: settings.value?.setupStep(at: "backup")?.reason) {
                    computer(state)
                    RemindAgain(ids: ["backup"], about: "When backup stops")
                }
            }
        }
        .onChange(of: state, initial: true) { _, now in
            // On Catalyst or when no phone offer is available, auto-open computer handoff when waiting.
            if now == .waiting, !finishing.isShown, !canOfferPhoneCustody {
                finishing = (true, false)
            }
        }
        .onChange(of: reachability.pairedLife) { _, _ in
            finishing = (false, false)
            hostOffer = nil
            selectedFolderPath = nil
            isKeepingHostKey = false
            hostKeyKept = false
            pendingConfirm = nil
            hostFailure = nil
        }
        .motion(Motion.standard, value: reachability.isOutOfReach)
        .sheetScroll { SheetHeader(close: close) }
        // Fixed `.large` detent keeps BackupKeyRows and CTAs steady when out-of-reach notices or long text change height.
        .fittedSheet(expands: true)
        .task(id: reachability.pairedLife) { await refreshBackup() }
        .onChange(of: reachability.isOutOfReach) { _, isAway in
            if !isAway { refreshBackInReach() }
        }
    }

    private func finishedAtComputer() {
        finishing = (false, false)
        Task { await refreshHostBackup() }
    }

    private func refreshBackInReach() {
        guard !isKeepingHostKey else { return }
        Task { await refreshBackup() }
    }

    private func refreshBackup() async {
        async let refreshSettings: Void = settingsActions.refreshSettings()
        async let refreshOffer: Void = refreshHostBackup()
        _ = await (refreshSettings, refreshOffer)
    }

    private var canOfferPhoneCustody: Bool {
        PhoneServices.canKeepBackupKey && (pendingConfirm != nil || hostOffer?.folders.isEmpty == false)
    }

    /// The computer's own copy: voluntary phone custody on iPhone when offered, or computer setup/repair (and Catalyst fallback).
    @ViewBuilder private func computer(_ state: ComputerBackup) -> some View {
        switch state {
        case .notSetUp, .waiting:
            if canOfferPhoneCustody {
                voluntaryPhoneCustody
            } else {
                SettingsFactRow(
                    title: "Computer", detail: state.words, isFlagged: state.needsHim && !reachability.isOutOfReach)
                Button("Set up backup") { finishing = (true, true) }
                    .buttonStyle(.pill(.filled))
                    .disabled(reachability.isOutOfReach)
                    .accessibilityIdentifier(AID.macStep(FinishStep.backup.rawValue))
            }
        case .broken:
            SettingsFactRow(
                title: "Computer", detail: state.words, isFlagged: state.needsHim && !reachability.isOutOfReach)
            Button("Fix backup") { finishing = (true, true) }
                .buttonStyle(.pill(.filled))
                .disabled(reachability.isOutOfReach)
                .accessibilityIdentifier(AID.macStep(FinishStep.backup.rawValue))
            // Broken and on: he can still turn it off.
            if let setting = settings.value?.setting("backup") {
                SettingsLiveSwitch(setting: setting)
            }
        case .on, .off, .unknown:
            if hostKeyKept {
                SettingsNoteLine(
                    text:
                        "Your backup key is saved on this \(DestinationCopy.device). iCloud Keychain sync may be off, so keep a separate copy too."
                )
            }
            if let setting = settings.value?.setting("backup") {
                SettingsLiveSwitch(setting: setting, title: "Computer", detail: state.words)
            } else {
                SettingsFactRow(title: "Computer", detail: state.words)
            }
        }
    }

    @ViewBuilder private var voluntaryPhoneCustody: some View {
        if let pending = pendingConfirm {
            SettingsNoteLine(
                text:
                    "Your backup key is saved on this \(DestinationCopy.device), but your computer has not confirmed it yet."
            )
            SettingsFailure(text: hostFailure)
            Button("Retry confirmation") { retryConfirmation(pending.keyId, generation: pending.generation) }
                .buttonStyle(.pill(.filled, isBusy: isKeepingHostKey))
                .disabled(isKeepingHostKey || reachability.isOutOfReach)
            Button("Confirm on my computer") { finishing = (true, true) }
                .buttonStyle(.pill(.quiet))
                .disabled(isKeepingHostKey || reachability.isOutOfReach)
        } else if let offer = hostOffer, let folder = selectedFolder {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if offer.folders.count > 1 {
                    ChoiceSelector(
                        label: "Where the copy goes", choices: offer.folders.map { ($0.path, $0.name) },
                        selection: folder.path
                    ) { selectedFolderPath = $0 }
                    .disabled(isKeepingHostKey)
                }
                let place = [offer.folders.count == 1 ? "In \(folder.name)" : nil, folder.free]
                    .compactMap(\.self).joined(separator: ", ")
                if !place.isEmpty {
                    Text(place).font(.line).foregroundStyle(Palette.muted)
                }
                SettingsNoteLine(
                    text:
                        "The key is stored in Keychain on this \(DestinationCopy.device). iCloud Keychain sync may be off, so keep a separate copy too."
                )
                SettingsFailure(text: hostFailure)
                Button(offer.isKeyUnsaved ? "Save recovery key" : "Start backup") {
                    keepOnPhone(in: folder)
                }
                .buttonStyle(.pill(.filled, isBusy: isKeepingHostKey))
                .disabled(isKeepingHostKey || reachability.isOutOfReach)
                Button("Do it on my computer") { finishing = (true, true) }
                    .buttonStyle(.pill(.quiet))
                    .disabled(isKeepingHostKey || reachability.isOutOfReach)
            }
        }
    }

    private func refreshHostBackup() async {
        guard PhoneServices.canKeepBackupKey else { return }
        let started = reachability.pairedLife
        let offer = await life.readHostBackup()
        guard reachability.pairedLife == started else { return }
        // Out of reach says nothing of the offer: what he was doing with it stays.
        if offer != nil || !reachability.isOutOfReach { hostOffer = offer }
    }

    private func keepOnPhone(in folder: HostBackup.Folder) {
        (isKeepingHostKey, hostFailure) = (true, nil)
        let generation = life.pairedLife?.generation
        Task {
            let result = await life.keepHostBackup(in: folder)
            await applyHostBackupResult(result, generation: generation)
        }
    }

    private func retryConfirmation(_ keyId: String, generation: Int?) {
        (isKeepingHostKey, hostFailure) = (true, nil)
        Task {
            let result = await life.confirmSavedBackupKey(keyId: keyId, generation: generation)
            await applyHostBackupResult(result, generation: generation)
        }
    }

    private func applyHostBackupResult(_ result: HostBackupCustodyResult, generation: Int?) async {
        let isCurrentPairing = generation == life.pairedLife?.generation
        switch result {
        case .confirmed:
            guard isCurrentPairing else {
                isKeepingHostKey = false
                keyRowsRefresh += 1
                return
            }
            await settingsActions.refreshSettings()
            let refreshed = await life.readHostBackup()
            guard generation == life.pairedLife?.generation else {
                isKeepingHostKey = false
                keyRowsRefresh += 1
                return
            }
            hostOffer = refreshed
            Motion.animate(Motion.standard) {
                (hostKeyKept, pendingConfirm, hostFailure, isKeepingHostKey) = (true, nil, nil, false)
                keyRowsRefresh += 1
            }
        case .savedLocallyNeedsConfirmation(let keyId, let reason):
            if isCurrentPairing {
                let refreshed = await life.readHostBackup()
                if generation == life.pairedLife?.generation { hostOffer = refreshed ?? hostOffer }
            }
            Motion.animate(Motion.standard) {
                if generation == life.pairedLife?.generation {
                    (hostKeyKept, pendingConfirm, hostFailure, isKeepingHostKey) = (
                        false, (keyId, generation), reason, false
                    )
                } else {
                    isKeepingHostKey = false
                }
                keyRowsRefresh += 1
            }
        case .failed(let reason):
            guard isCurrentPairing else {
                isKeepingHostKey = false
                return
            }
            let refreshed = await life.readHostBackup()
            guard generation == life.pairedLife?.generation else {
                isKeepingHostKey = false
                return
            }
            hostOffer = refreshed ?? hostOffer
            Motion.animate(Motion.standard) {
                (hostKeyKept, pendingConfirm, hostFailure, isKeepingHostKey) = (false, nil, reason, false)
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

/// Saved backup keys first, then the computer's part, then the phone’s own copy on iPhone, then any reach notice.
private struct BackupContent<Computer: View>: View {
    let phone: String
    var isBackingUp = false
    var failure: String?
    var keyRowsRefresh = 0
    var reachNotice: String?
    /// Nil: this phone has nowhere to send its copy.
    var backUpPhone: (() -> Void)?
    let openFull: () -> Void
    @ViewBuilder let computer: Computer

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            // First: what the computer says under them comes, goes and changes height, and they must not move with it.
            BackupKeyRows(refresh: keyRowsRefresh)
            computer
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
            if let reachNotice {
                SettingsNoteLine(text: reachNotice)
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
