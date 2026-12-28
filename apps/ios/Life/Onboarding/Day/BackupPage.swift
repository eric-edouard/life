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
    /// Its key is in his Keychain, by this page.
    @State private var isKept = false
    @State private var failure: String?

    private var folder: HostBackup.Folder? {
        offer?.folders.first { $0.path == path } ?? offer?.folders.first
    }
    private var isOn: Bool { isKept || (isLit && !isSaving && failure == nil) }

    var body: some View {
        if isAtComputer {
            ComputerMomentPage(
                words: .init(
                    title: "Keep a spare copy", lead: Self.lead, done: "Backup is on",
                    doneLead: "The first copy is made tonight.\nSave the recovery key your computer shows."),
                step: "backup", isLit: isLit, leave: leave
            ) { BackupPicture(isOn: $0) }
        } else {
            here
        }
    }

    private static let lead = "It’s locked on your computer first.\nOnly you can open it."

    private var here: some View {
        DayPage(
            title: isOn ? "Backup is on" : "Keep a spare copy",
            lead: isOn ? doneLead : Self.lead
        ) {
            BackupPicture(isOn: isOn)
        } middle: {
            if !isOn, let offer, let folder {
                VStack(spacing: Metrics.Spacing.m) {
                    if offer.folders.count > 1 {
                        ChoiceSelector(
                            label: "Where the copy goes", choices: offer.folders.map { ($0.path, $0.name) },
                            selection: folder.path
                        ) { path = $0 }
                        .disabled(isSaving)
                    }
                    Text(Self.place(folder, isNamed: offer.folders.count == 1)).font(.line)
                        .foregroundStyle(Palette.muted)
                    SettingsFailure(text: failure)
                }
            }
        } foot: {
            if isOn {
                DayButton(title: "Next") { leave(.next) }
            } else if let folder {
                DayButton(title: failure == nil ? "Keep a copy" : "Try again", isBusy: isSaving) {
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
            ? "The first copy is made tonight.\nIts key is on this \(DestinationCopy.device), and in iCloud Keychain if you use it."
            : "A new copy is made every night."
    }

    private static func place(_ folder: HostBackup.Folder, isNamed: Bool) -> String {
        [isNamed ? "In \(folder.name)" : nil, folder.free].compactMap(\.self).joined(separator: ", ")
    }

    private func look() async {
        guard !isLit, offer == nil else { return }
        let found = await life.readHostBackup()
        // Nowhere to put it from here: the computer's own window takes any folder.
        guard let found, !found.folders.isEmpty else {
            isAtComputer = true
            return
        }
        Motion.animate(Motion.onboardingStep) { offer = found }
    }

    /// Starts it, keeps its key, and only then tells the computer to stop showing it. Tried again after a lost answer, the
    /// computer tells the same key.
    private func keep(in folder: HostBackup.Folder) {
        (isSaving, failure) = (true, nil)
        Task {
            let refusal = await life.keepHostBackup(in: folder)
            // Refused, the computer may offer other folders now: only the one it started in, for the same key.
            let offered = refusal == nil ? offer : await life.readHostBackup() ?? offer
            // None is left: a backup is set there, or its folders are taken. Its own window says so.
            let isNowhere = refusal != nil && offered?.folders.isEmpty != false
            if refusal == nil || isNowhere { await life.refreshSettings() }
            Motion.animate(Motion.onboardingStep) {
                (isKept, failure, isSaving) = (refusal == nil, refusal, false)
                (offer, isAtComputer) = (offered, isNowhere)
            }
        }
    }
}
