import LifeActions
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// The paired computer's login password kept on this iPhone behind Face ID, shared by Unlock from iPhone and Run once.
struct VaultComputerPasswordPage: View {
    @Environment(VaultSummary.self) private var summary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var method = InlineFaceID.Method.passcode
    @State private var deleteFailed = false
    @State private var didConfirmSaved = false
    @State private var scope = UUID()

    private var isSaved: Bool {
        if deleteFailed && didConfirmSaved { return true }
        return summary.isComputerPasswordSaved.value == true
    }

    private var isCheckFailed: Bool {
        !deleteFailed && summary.isComputerPasswordSaved == .failed(last: nil, at: nil)
    }

    @State private var retry = 0

    var body: some View {
        let unlockState = settingsActions.unlockState(for: settingsRead.value)
        SettingsPageScaffold(
            title: "Computer password",
            question: "The password you type to open your computer.",
            ask: .security
        ) {
            if !dynamicTypeSize.isAccessibilitySize {
                UnlockKeyPicture(
                    usesTouchID: method == .touchID, teeth: isSaved ? UnlockKeyPicture.longest : 0, isKept: isSaved
                )
                .aspectRatio(2.5, contentMode: .fit)
                .frame(maxWidth: .infinity)
                .padding(.bottom, Metrics.Spacing.m)
                .accessibilityHidden(true)
            }

            if !reachability.isPaired {
                Text("Pair a computer first.")
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                let connZoom = zoomID(scope, "connection")
                Button("Connection") {
                    door.openSettings(.phone(.connection), zoom: .from(connZoom))
                }
                .buttonStyle(.pill(.filled))
                .pageZoomSource(connZoom)
                .padding(.top, Metrics.Spacing.l)
            } else if isCheckFailed {
                Text("Couldn’t check whether it’s saved.")
                    .font(.body15)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Try again") { retry += 1 }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .padding(.top, Metrics.Spacing.m)
            } else if isSaved {
                savedBody
            } else {
                notSavedBody(unlockState)
            }
        }
        .task(id: scenePhase == .active && door.isSettingsUncovered ? retry : nil) {
            guard scenePhase == .active, door.isSettingsUncovered else { return }
            method = await LifeStore.ownerCheckMethod()
            await refresh()
        }
    }

    @ViewBuilder private var savedBody: some View {
        Text("Saved on this \(DestinationCopy.device), behind \(VaultCopy.checkName(for: method)).")
            .font(.body15)
            .foregroundStyle(Palette.fg)
            .fixedSize(horizontal: false, vertical: true)

        SettingsGroupTitle(title: "Used for")
        VaultRowButton(
            title: "Unlock from \(DestinationCopy.device)",
            detail: "Opens your computer’s lock screen",
            leading: { VaultIconTile(mark: .lock) },
            zooming: { door.open(.computer(.unlock), zoom: .from($0)) }
        )
        HStack(spacing: Metrics.Spacing.m) {
            VaultIconTile(mark: .computer)
            SettingsRowWords(
                title: "Run once",
                detail: "Runs one command as administrator when you approve it",
                isFlagged: false
            )
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.Settings.row)
        .accessibilityElement(children: .combine)

        Button("Delete from this \(DestinationCopy.device)") {
            confirmDelete()
        }
        .buttonStyle(.pill(.quiet))
        .padding(.top, Metrics.Spacing.l)

        VaultStatusLine(
            text: deleteFailed
                ? "Couldn’t delete the computer password. Try again."
                : "Unlock stays on for your computer. Turn it off in Unlock from \(DestinationCopy.device).",
            isFlagged: deleteFailed
        )
    }

    @ViewBuilder private func notSavedBody(_ unlockState: UnlockState) -> some View {
        if unlockState == .noBiometry {
            Text("Needs \(PhoneBiometry.current.name) on this \(DestinationCopy.device).")
                .font(.body15)
                .foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
            Text(UnlockTrouble.noBiometry.detail)
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Metrics.Spacing.s)
        } else if unlockState == .atComputerOnly {
            Text(unlockState.whyNot)
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            Text("Not saved on this \(DestinationCopy.device). Life asks for it when you set up Unlock.")
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            let unlockZoom = zoomID(scope, "setupUnlock")
            Button("Set up Unlock") {
                door.open(.computer(.unlock), zoom: .from(unlockZoom))
            }
            .buttonStyle(.pill(.filled))
            .pageZoomSource(unlockZoom)
            .padding(.top, Metrics.Spacing.l)
        }
    }

    private func refresh() async {
        await summary.refreshLocal()
        if summary.isComputerPasswordSaved.value == true {
            didConfirmSaved = true
        } else if !deleteFailed, summary.isComputerPasswordSaved.value == false {
            didConfirmSaved = false
        }
    }

    private func confirmDelete() {
        guard let capturedLink = settingsActions.pairedComputer else { return }
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Delete the computer password?",
                    message: "You type it again the next time you unlock or run something.",
                    action: "Delete",
                    isDestructive: true
                ) {
                    let deleted = settingsActions.forgetComputerPassword(for: capturedLink)
                    if deleted {
                        deleteFailed = false
                        didConfirmSaved = false
                        summary.updateComputerPasswordSaved(false)
                        Task { await summary.refreshLocal() }
                    } else {
                        didConfirmSaved = true
                        deleteFailed = true
                    }
                }
            ),
            zoom: .system
        )
    }
}
