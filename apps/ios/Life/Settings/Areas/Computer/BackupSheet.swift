import Foundation
import LifeNavigation
import LifeReadState
import LifeSettingsMeta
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
    @Environment(VaultStore.self) private var vault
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
    @State private var pendingConfirm: (keyId: String, paired: PairedLife)?
    @State private var hostFailure: String?
    @State private var keyRowsRefresh = 0

    private var selectedFolder: HostBackup.Folder? {
        hostOffer?.folders.first { $0.path == selectedFolderPath } ?? hostOffer?.folders.first
    }

    var body: some View {
        let state = ComputerBackup(
            settings.value, isKeyUnsaved: hostOffer?.isKeyUnsaved == true || pendingConfirm != nil)
        BackupContent(
            isJoined: state == .on, phone: phone, isBackingUp: isBackingUp, failure: failure,
            keyRowsRefresh: keyRowsRefresh,
            backUpPhone: sync.isPaired ? { backUp() } : nil,
            openFull: {
                close()
                door.openSettings(.phone(.phoneBackup), zoom: .system)
            }
        ) {
            if finishing.isShown {
                FinishAtComputer(step: .backup, opensAtOnce: finishing.asks) { finishedAtComputer() }
            } else {
                Text(state == .on ? state.means : settings.value?.setupStep(at: "backup")?.reason ?? state.means)
                    .font(.titleLight).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                LastKnownLine()
                computer(state)
                // Its buttons wait for the computer: why, beside them.
                if let why = reachability.whyOutOfReach { SettingsNoteLine(text: why) }
                RemindAgain(ids: ["backup"], about: "When backup stops")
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
        // A changing computer status must not move the top of the sheet or the saved keys.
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
            Button("Retry confirmation") { retryConfirmation(pending.keyId, paired: pending.paired) }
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
        let offer = await vault.readHostBackup()
        guard reachability.pairedLife == started else { return }
        // Out of reach says nothing of the offer: what he was doing with it stays.
        if offer != nil || !reachability.isOutOfReach { hostOffer = offer }
    }

    private func keepOnPhone(in folder: HostBackup.Folder) {
        guard !isKeepingHostKey, let paired = reachability.pairedLife else { return }
        (isKeepingHostKey, hostFailure) = (true, nil)
        Task {
            guard reachability.pairedLife == paired else { return }
            let result = await vault.keepHostBackup(in: folder)
            await applyHostBackupResult(result, paired: paired)
        }
    }

    private func retryConfirmation(_ keyId: String, paired: PairedLife) {
        guard !isKeepingHostKey, reachability.pairedLife == paired else { return }
        (isKeepingHostKey, hostFailure) = (true, nil)
        Task {
            guard reachability.pairedLife == paired else { return }
            let result = await vault.confirmSavedBackupKey(keyId: keyId, generation: paired.generation)
            await applyHostBackupResult(result, paired: paired)
        }
    }

    private func applyHostBackupResult(_ result: HostBackupCustodyResult, paired: PairedLife) async {
        // Any locally saved key belongs in BackupKeyRows even if the pairing changed mid-flight.
        switch result {
        case .confirmed, .savedLocallyNeedsConfirmation: keyRowsRefresh += 1
        case .failed: break
        }
        guard reachability.pairedLife == paired else { return }
        if case .confirmed = result {
            await settingsActions.refreshSettings()
            guard reachability.pairedLife == paired else { return }
        }
        let refreshed = await vault.readHostBackup()
        guard reachability.pairedLife == paired else { return }
        Motion.animate(Motion.standard) {
            switch result {
            case .confirmed:
                hostOffer = refreshed
                (hostKeyKept, pendingConfirm, hostFailure, isKeepingHostKey) = (true, nil, nil, false)
            case .savedLocallyNeedsConfirmation(let keyId, let reason):
                hostOffer = refreshed ?? hostOffer
                (hostKeyKept, pendingConfirm, hostFailure, isKeepingHostKey) = (
                    false, (keyId, paired), reason, false
                )
            case .failed(let reason):
                hostOffer = refreshed ?? hostOffer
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

/// The sheet's static illustration and title, kept above saved backup keys so their slot never moves.
private struct BackupHead: View {
    let isJoined: Bool

    var body: some View {
        BrokenLinkPicture(isJoined: isJoined) {
            LaptopPicture(screen: .memory).frame(width: Metrics.Settings.linkedLaptop)
        } end: {
            DrivePicture(isBackingUp: isJoined).frame(height: Metrics.Settings.linkedThing)
        }
        Text("Backup").font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
    }
}

/// Static heading, saved backup keys in one stable slot, variable computer controls, then this phone's copy on iPhone.
private struct BackupContent<Computer: View>: View {
    let isJoined: Bool
    let phone: String
    var isBackingUp = false
    var failure: String?
    var keyRowsRefresh = 0
    /// Nil: this phone has nowhere to send its copy.
    var backUpPhone: (() -> Void)?
    let openFull: () -> Void
    @ViewBuilder let computer: Computer

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            BackupHead(isJoined: isJoined)
            // Above all variable computer copy and FinishAtComputer so saved keys never jump on load, drop, or return.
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
        }
    }
}

#if DEBUG
    #Preview("Backup: each state") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xxl) {
                ForEach(ComputerBackup.allCases, id: \.self) { state in
                    BackupContent(
                        isJoined: state == .on,
                        phone: state == .unknown ? "Unknown" : "Copied 07:15. 12 recording files waiting",
                        failure: state == .broken ? "Connect to Wi-Fi or a charger, then try again." : nil,
                        backUpPhone: { /* made up */  }, openFull: { /* made up */  }
                    ) {
                        if state == .waiting {
                            FinishStageLook(
                                stage: FinishStage(.backup, state: .open, hasAsked: true), act: { /* made up */  })
                        } else {
                            Text(state.means).font(.titleLight).foregroundStyle(Palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            SettingsSwitchLine(title: "Computer", detail: state.words, isOn: state == .on) {
                                _ in /* made up */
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
