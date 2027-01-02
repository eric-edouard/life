import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The Sync sheet presented over onboarding's `DayLoginsPage`.
struct VaultSyncSheet: View {
    let close: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isPendingUnconfirmed = false
    @State private var forceClose = 0

    var body: some View {
        VaultSyncFlow(
            isMac: !PhoneServices.keepsPaymentCards,
            isSheet: true,
            isPendingUnconfirmed: $isPendingUnconfirmed,
            forceCloseTrigger: forceClose
        )
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheetScroll { SheetHeader(title: "Sync", close: attemptClose) }
        .fittedSheet()
    }

    private func attemptClose() {
        guard isPendingUnconfirmed else {
            close()
            return
        }
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Leave without checking?",
                    message: "Both keys disappear from this screen. Keep the two you saved.",
                    action: "Leave",
                    isDestructive: true
                ) {
                    forceClose += 1
                    close()
                }
            ),
            zoom: .system
        )
    }
}

/// Step heading used inside guided Vault Sync steps.
struct VaultSyncStepHeader: View {
    let title: String
    let lead: String?
    var focus: AccessibilityFocusState<Bool>.Binding

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(title)
                .font(.settingsFigure)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused(focus)
            if let lead, !lead.isEmpty {
                Text(lead)
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.bottom, Metrics.Spacing.xs)
    }
}

/// Shared Remember-key toggle shown in key entry and Recovery key steps.
struct VaultSyncRememberToggle: View {
    let canRememberKey: Bool
    let rememberKey: Bool
    let method: InlineFaceID.Method
    let onToggle: (Bool) -> Void

    var body: some View {
        if canRememberKey {
            let check = VaultCopy.checkName(for: method)
            SettingsSwitchLine(
                title: "Remember on this \(DestinationCopy.device)",
                detail: "Opens with \(check). It is forgotten if \(check) changes.",
                isOn: rememberKey,
                set: onToggle
            )
        }
    }
}

/// Opt-in iCloud Keychain switch shown under Remember on first setup and Recovery key steps (#7207).
struct VaultSyncCloudKeyToggle: View {
    let isOn: Bool
    let isDisabled: Bool
    let onToggle: (Bool) -> Void

    var body: some View {
        SettingsSwitchLine(
            title: "Keep the key in iCloud Keychain",
            detail:
                "Your other Apple devices can then open the copies without typing it. Apple can’t read it. Turning this off removes it from all of them.",
            isOn: isOn,
            set: onToggle
        )
        .disabled(isDisabled)
        .accessibilityIdentifier("vault.sync.cloudKey")
    }
}

/// Recovery key step reached from Sync Review.
struct VaultSyncRecoveryKeyView: View {
    let keyVersion: String?
    let canRememberKey: Bool
    let rememberKey: Bool
    let syncKeyInCloud: Bool
    let isBusy: Bool
    let failure: String?
    let canRotate: Bool
    let canReset: Bool
    let method: InlineFaceID.Method
    var focus: AccessibilityFocusState<Bool>.Binding
    let onToggleRemember: (Bool) -> Void
    let onToggleCloudKey: (Bool) -> Void
    let onRotate: () -> Void
    let onReset: () -> Void
    let onBack: () -> Void

    var body: some View {
        let isV1 = keyVersion == "v1"
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VaultSyncStepHeader(title: "Recovery key", lead: nil, focus: focus)
            VaultSyncRememberToggle(
                canRememberKey: canRememberKey,
                rememberKey: rememberKey,
                method: method,
                onToggle: onToggleRemember
            )
            VaultSyncCloudKeyToggle(
                isOn: syncKeyInCloud,
                isDisabled: isBusy,
                onToggle: onToggleCloudKey
            )
            VaultStatusLine(text: failure, isFlagged: true)
            if canRotate {
                VaultRowButton(
                    title: "Change recovery key",
                    detail: "Get a new one. Every copy on your computer is locked again with it."
                        + (isV1 ? " Your key is an older kind. The new kind catches typing mistakes." : ""),
                    id: "vault.sync.rotate",
                    leading: { VaultIconTile(mark: .key) },
                    zooming: { _ in onRotate() }
                )
            }
            if canReset {
                VaultRowButton(
                    title: "Erase computer copies",
                    detail: "Start again with a new key. Nothing on your devices is deleted.",
                    isFlagged: true,
                    id: "vault.sync.reset",
                    leading: { VaultIconTile(mark: .switchModel) },
                    zooming: { _ in onReset() }
                )
            }
            Button("Back to your copies", action: onBack)
                .buttonStyle(.pill(.quiet, size: .row))
                .padding(.top, Metrics.Spacing.s)
        }
    }
}

/// Guided Change key / Erase computer copies confirmation step keeping both keys visible.
struct VaultSyncKeyReplaceView: View {
    let isErase: Bool
    let previousKey: String?
    let nextKey: String?
    @Binding var entry: String
    let isBusy: Bool
    let failure: String?
    var focus: AccessibilityFocusState<Bool>.Binding
    let onSubmit: () -> Void
    let onCancel: () -> Void

    private var trimmedEntry: String {
        entry.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VaultSyncStepHeader(
                title: "Save your new key",
                lead: isErase
                    ? "The old copies are erased only after you type this key."
                    : "Keep both until the change is confirmed.",
                focus: focus
            )
            if let old = previousKey {
                VaultKeyPlate(
                    key: old,
                    title: isErase ? "Previous key" : "Current key",
                    copyLabel: isErase ? "Copy previous key" : "Copy current key"
                )
            }
            if let next = nextKey {
                VaultKeyPlate(key: next, title: "New key", copyLabel: "Copy new key")
            }
            SignInField(prompt: "New recovery key", text: $entry, content: nil, isSecret: true)
                .onSubmit { if !trimmedEntry.isEmpty { onSubmit() } }
            VStack(spacing: Metrics.Spacing.s) {
                if isErase {
                    Button("Erase and start again", role: .destructive, action: onSubmit)
                        .buttonStyle(.pill(.filled, isBusy: isBusy, busyStatus: isBusy ? "Erasing" : nil))
                        .disabled(trimmedEntry.isEmpty || isBusy)
                        .stands(as: "vault.sync.primary")
                } else {
                    Button("Change key", action: onSubmit)
                        .buttonStyle(.pill(.filled, isBusy: isBusy, busyStatus: isBusy ? "Changing" : nil))
                        .disabled(trimmedEntry.isEmpty || isBusy)
                        .stands(as: "vault.sync.primary")
                }
                Button("Cancel", action: onCancel)
                    .buttonStyle(.pill(.quiet))
                    .disabled(isBusy)
            }
            VaultStatusLine(text: failure, isFlagged: true)
        }
    }
}

/// "Not confirmed yet" step: primary action and status line ALWAYS appear above both key plates.
struct VaultSyncPendingView: View {
    let resolution: VaultSync.PendingResolution
    let previousKey: String?
    let nextKey: String?
    let isBusy: Bool
    let failure: String?
    var focus: AccessibilityFocusState<Bool>.Binding
    let onCheck: () -> Void
    let onRetry: () -> Void
    let onCompareAgain: () -> Void

    private var statusMessage: String? {
        switch resolution {
        case .checking: failure
        case .retryable: "The change did not go through. You can safely try again."
        case .needsReload: "Your computer has something else now. Keep both keys, then compare again."
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VaultSyncStepHeader(
                title: "Not confirmed yet",
                lead:
                    "Your computer didn’t answer in time, so Life can’t tell if the change was saved. Keep this screen open and keep both keys.",
                focus: focus
            )

            // Button and status line ALWAYS come first, above the key plates.
            VStack(spacing: Metrics.Spacing.s) {
                switch resolution {
                case .checking:
                    Button("Check", action: onCheck)
                        .buttonStyle(.pill(.filled, isBusy: isBusy, busyStatus: isBusy ? "Checking" : nil))
                        .disabled(isBusy)
                        .stands(as: "vault.sync.primary")
                case .retryable:
                    Button("Try again", action: onRetry)
                        .buttonStyle(.pill(.filled, isBusy: isBusy, busyStatus: isBusy ? "Trying again" : nil))
                        .disabled(isBusy)
                        .stands(as: "vault.sync.primary")
                    Button("Check", action: onCheck)
                        .buttonStyle(.pill(.quiet))
                        .disabled(isBusy)
                case .needsReload:
                    Button("Compare again", action: onCompareAgain)
                        .buttonStyle(.pill(.filled, isBusy: isBusy, busyStatus: isBusy ? "Comparing" : nil))
                        .disabled(isBusy)
                        .stands(as: "vault.sync.primary")
                }
            }

            VaultStatusLine(text: statusMessage, isFlagged: resolution != .checking || failure != nil)

            if let old = previousKey {
                VaultKeyPlate(key: old, title: "Previous key", copyLabel: "Copy previous key")
            }
            if let next = nextKey {
                VaultKeyPlate(key: next, title: "New key", copyLabel: "Copy new key")
            }
        }
    }
}

/// Recovery key plate (`Palette.card`, radius 18, padding 16): `LV2.` on its own line, then six 8-char groups in a
/// 2x3 grid (1 column from `.accessibility1`), monospace 17 pt, selectable, with local-only 120 s `CopyButton`.
struct VaultKeyPlate: View {
    let key: String
    let title: String
    let copyLabel: String
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var parsedV2: [String]? {
        guard key.hasPrefix("LV2.") else { return nil }
        let groups = key.dropFirst(4).split(separator: ".").map(String.init)
        return groups.count == 6 ? groups : nil
    }

    private var spokenKey: String {
        if let groups = parsedV2 {
            let spelled = groups.map { $0.map(String.init).joined(separator: " ") }.joined(separator: ", ")
            return "\(title), L V 2, \(spelled)"
        }
        return "\(title), \(key.map(String.init).joined(separator: " "))"
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(title)
                    .font(.heading)
                    .foregroundStyle(Palette.muted)
                    .padding(.trailing, Metrics.tapTarget)

                if let groups = parsedV2 {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(verbatim: "LV2.")
                            .font(.recoveryKey)
                            .foregroundStyle(Palette.muted)
                        let columns = Array(
                            repeating: GridItem(
                                .flexible(minimum: 80), spacing: Metrics.Spacing.l, alignment: .leading),
                            count: dynamicTypeSize.isAccessibilitySize ? 1 : 2
                        )
                        LazyVGrid(columns: columns, alignment: .leading, spacing: Metrics.Spacing.xs) {
                            ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                                Text(verbatim: group)
                                    .font(.recoveryKey)
                                    .foregroundStyle(Palette.fg)
                            }
                        }
                    }
                    .textSelection(.enabled)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(spokenKey)
                } else {
                    Text(verbatim: key)
                        .font(.recoveryKey)
                        .foregroundStyle(Palette.fg)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel(spokenKey)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            CopyButton(
                text: key,
                label: copyLabel,
                expiresAt: Date().addingTimeInterval(120),
                localOnly: true
            )
            .offset(x: 6, y: -6)
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
        .privacySensitive()
    }
}
