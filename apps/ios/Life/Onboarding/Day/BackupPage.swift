import Foundation
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// A spare copy, started from here: the computer says which cloud folders it has, one tap starts it, and its key goes
/// into the person's own Keychain. A computer with no such folder, or one that can't be asked, opens its own window.
struct BackupPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(LifeStore.self) private var life
    @State private var offer: HostBackup?
    @State private var isAtComputer = false
    @State private var path: String?
    @State private var isSaving = false
    /// Its key is in his Keychain and confirmed with the computer by this page.
    @State private var isKept = false
    /// Saved locally, awaiting host confirmation for this key ID and pairing generation.
    @State private var pendingConfirm: (keyId: String, generation: UUID?)?
    @State private var failure: String?

    private var folder: HostBackup.Folder? {
        offer?.folders.first { $0.path == path } ?? offer?.folders.first
    }
    private var isOn: Bool {
        isKept || (isLit && offer?.isKeyUnsaved != true && !isSaving && failure == nil && pendingConfirm == nil)
    }

    var body: some View {
        if isAtComputer || !PhoneServices.canKeepBackupKey {
            ComputerMomentPage(
                words: .init(
                    title: "Keep a spare copy", lead: Self.lead, done: "Backup is on",
                    doneLead: "Copies run while your computer is awake.\nSave the recovery key your computer shows."),
                step: "backup", isLit: isLit && offer?.isKeyUnsaved != true, leave: leave
            ) { BackupPicture(isOn: $0) }
        } else {
            here
        }
    }

    private static let lead = "It’s locked on your computer first.\nOnly you can open it."

    private var here: some View {
        DayPage(
            title: isOn
                ? "Backup is on"
                : pendingConfirm != nil ? "Key saved on this \(DestinationCopy.device)" : "Keep a spare copy",
            lead: isOn ? doneLead : Self.lead
        ) {
            BackupPicture(isOn: isOn)
        } middle: {
            if !isOn {
                VStack(spacing: Metrics.Spacing.m) {
                    if pendingConfirm == nil, let offer, let folder {
                        if offer.folders.count > 1 {
                            ChoiceSelector(
                                label: "Where the copy goes", choices: offer.folders.map { ($0.path, $0.name) },
                                selection: folder.path
                            ) { path = $0 }
                            .disabled(isSaving)
                        }
                        Text(Self.place(folder, isNamed: offer.folders.count == 1)).font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                    SettingsFailure(text: failure)
                }
            }
        } foot: {
            if isOn {
                DayButton(title: "Next") { leave(.next) }
            } else if let pending = pendingConfirm {
                DayButton(title: "Retry confirmation", isBusy: isSaving) {
                    life.reportUiFailure("backup", action: "retry")
                    retryConfirmation(pending.keyId, generation: pending.generation)
                }
                DayQuiet(title: "Confirm on my computer") { isAtComputer = true }.disabled(isSaving)
            } else if let folder {
                DayButton(
                    title: failure == nil
                        ? (offer?.isKeyUnsaved == true ? "Save recovery key" : "Keep a copy") : "Try again",
                    isBusy: isSaving
                ) {
                    if failure != nil { life.reportUiFailure("backup", action: "retry") }
                    keep(in: folder)
                }
                DayQuiet(title: "Do it on my computer") { isAtComputer = true }.disabled(isSaving)
            } else {
                DayWait(words: "Looking for a place on your computer")
            }
        }
        .task { await look() }
        .onChange(of: failure) { _, next in
            if next != nil { life.reportUiFailure("backup", action: "shown") }
        }
        .onChange(of: isOn) { _, next in
            if next { life.clearUiFailure("backup") }
        }
    }

    private var doneLead: String {
        isKept
            ? "Copies run while your computer is awake.\nYour key is on this \(DestinationCopy.device). iCloud Keychain sync may be off, so keep a separate copy too."
            : "Copies run while your computer is awake."
    }

    private static func place(_ folder: HostBackup.Folder, isNamed: Bool) -> String {
        [isNamed ? "In \(folder.name)" : nil, folder.free].compactMap(\.self).joined(separator: ", ")
    }

    private func look() async {
        guard PhoneServices.canKeepBackupKey, offer == nil else { return }
        let found = await life.readHostBackup()
        // Nowhere to put it from here: the computer's own window takes any folder.
        guard let found, (!found.folders.isEmpty || (isLit && !found.isKeyUnsaved)) else {
            isAtComputer = true
            return
        }
        Motion.animate(Motion.onboardingStep) { offer = found }
    }

    /// Starts it, keeps its key with read-back, and confirms with the computer using the key ID.
    private func keep(in folder: HostBackup.Folder) {
        (isSaving, failure) = (true, nil)
        let generation = life.pairedLife?.generation
        Task {
            let result = await life.keepHostBackup(in: folder)
            await apply(result, generation: generation)
        }
    }

    private func retryConfirmation(_ keyId: String, generation: UUID?) {
        (isSaving, failure) = (true, nil)
        Task {
            let result = await life.confirmSavedBackupKey(keyId: keyId, generation: generation)
            await apply(result, generation: generation)
        }
    }

    private func apply(_ result: HostBackupCustodyResult, generation: UUID?) async {
        switch result {
        case .confirmed:
            await life.refreshSettings()
            Motion.animate(Motion.onboardingStep) {
                (isKept, pendingConfirm, failure, isSaving) = (true, nil, nil, false)
            }
        case .savedLocallyNeedsConfirmation(let keyId, let reason):
            let offered = await life.readHostBackup() ?? offer
            Motion.animate(Motion.onboardingStep) {
                (isKept, pendingConfirm, failure, isSaving) = (false, (keyId, generation), reason, false)
                offer = offered
            }
        case .failed(let reason):
            let offered = await life.readHostBackup() ?? offer
            let isNowhere = offered?.folders.isEmpty != false
            if isNowhere { await life.refreshSettings() }
            Motion.animate(Motion.onboardingStep) {
                (isKept, pendingConfirm, failure, isSaving) = (false, nil, reason, false)
                (offer, isAtComputer) = (offered, isNowhere)
            }
        }
    }
}
