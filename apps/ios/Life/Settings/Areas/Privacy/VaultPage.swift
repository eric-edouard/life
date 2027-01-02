import LifeActions
import LifeNavigation
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Your Vault: a calm index grouped by where things are. Every row is always present in a fixed order and fed from
/// `VaultSummary` so frame 0 never reads the Keychain or shifts as values land.
struct VaultPage: View {
    @Environment(VaultSummary.self) private var summary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeReachability.self) private var reachability
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase

    private var isMac: Bool { !PhoneServices.keepsPaymentCards }

    var body: some View {
        SettingsPageScaffold(
            title: "Your Vault",
            question: isMac ? "What Life can use to sign in." : "What Life can use to sign in and pay.",
            ask: .security,
            isWide: isMac
        ) {
            if isMac {
                settingsColumns(firstGap: Metrics.Spacing.xl) {
                    deviceGroup(isFirst: true)
                    messagesGroup
                } second: {
                    computerGroup(isFirst: true)
                    copiesGroup
                }
            } else {
                VaultDevicePicture(mode: .hub)
                deviceGroup(isFirst: true)
                computerGroup(isFirst: false)
                copiesGroup
                messagesGroup
            }
        }
        .task { await summary.refreshAll() }
        .onChange(of: scenePhase) { _, next in
            if next == .active { Task { await summary.refreshAll() } }
        }
        .onChange(of: settingsActions.vaultAdditions) {
            Task { await summary.refreshLocal() }
        }
        .task(id: door.isSettingsUncovered) {
            if door.isSettingsUncovered { await summary.refreshAll() }
        }
    }

    // MARK: Groups

    @ViewBuilder private func deviceGroup(isFirst: Bool) -> some View {
        SettingsGroupTitle(title: DestinationCopy.vaultDeviceGroup, isFirst: isFirst)
        let logins = loginsRowState
        VaultRowButton(
            title: "Logins",
            detail: logins.detail,
            isFlagged: logins.isFlagged,
            id: AID.vaultPart("logins"),
            standMark: "vault.hub.logins",
            leading: { VaultIconTile(mark: .key) },
            zooming: { door.openSettings(.vaultPart(.logins), zoom: .from($0)) }
        )
        if isMac {
            HStack(spacing: Metrics.Spacing.m) {
                VaultIconTile(mark: .card)
                SettingsRowWords(
                    title: "Payment cards",
                    detail: DestinationCopy.vaultCardsAbsenceNote,
                    isFlagged: false
                )
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .accessibilityElement(children: .combine)
            .stands(as: "vault.hub.cards")
        } else {
            let cards = cardsRowState
            VaultRowButton(
                title: "Payment cards",
                detail: cards.detail,
                isFlagged: cards.isFlagged,
                id: AID.vaultPart("cards"),
                standMark: "vault.hub.cards",
                leading: { VaultIconTile(mark: .card) },
                zooming: { door.openSettings(.vaultPart(.cards), zoom: .from($0)) }
            )
        }
        if PhoneServices.canUnlockComputer {
            let password = computerPasswordRowState
            VaultRowButton(
                title: "Computer password",
                detail: password.detail,
                isFlagged: password.isFlagged,
                id: AID.vaultPart("computerPassword"),
                standMark: "vault.hub.computerPassword",
                leading: { VaultIconTile(mark: .computer) },
                zooming: { door.openSettings(.vaultPart(.computerPassword), zoom: .from($0)) }
            )
        }
    }

    @ViewBuilder private func computerGroup(isFirst: Bool) -> some View {
        SettingsGroupTitle(title: DestinationCopy.vaultComputerGroup, isFirst: isFirst)
        let isComputerAway =
            reachability.isOutOfReach || summary.retainedSessions.isFailed || summary.onePassword.isFailed
        let sites = sitesRowState
        VaultRowButton(
            title: "Signed-in sites",
            detail: sites.detail,
            isFlagged: sites.isFlagged,
            isMuted: isComputerAway && summary.retainedSessions.value != nil,
            id: AID.vaultPart("sites"),
            standMark: "vault.hub.sites",
            leading: { VaultIconTile(mark: .globe) },
            zooming: { door.openSettings(.vaultPart(.sites), zoom: .from($0)) }
        )
        let op = onePasswordRowState
        VaultRowButton(
            title: "1Password",
            detail: op.detail,
            isFlagged: op.isFlagged,
            isMuted: isComputerAway && summary.onePassword.value != nil && !op.isFlagged,
            id: AID.onePassword,
            standMark: "vault.hub.onePassword",
            leading: {
                ProductTile(
                    product: .onePassword, name: "1Password", isOn: summary.onePassword.value?.connected != false)
            },
            zooming: { door.openSettings(.vaultPart(.onePassword), zoom: .from($0)) }
        )
        if let lastKnown = computerLastKnownDate, isComputerAway {
            VaultLastKnownLine(date: lastKnown)
        }
    }

    @ViewBuilder private var copiesGroup: some View {
        SettingsGroupTitle(title: "Copies")
        let sync = syncRowState
        VaultRowButton(
            title: "Sync",
            detail: sync.detail,
            isFlagged: sync.isFlagged,
            id: AID.vaultPart("sync"),
            standMark: "vault.hub.sync",
            leading: { VaultIconTile(mark: .switchModel) },
            zooming: { door.openSettings(.vaultPart(.sync), zoom: .from($0)) }
        )
    }

    @ViewBuilder private var messagesGroup: some View {
        SettingsGroupTitle(title: "From your messages")
        VaultRowButton(
            title: "Codes and passwords",
            detail: "Kept apart, with its own key",
            id: AID.vaultPart("codes"),
            standMark: "vault.hub.codes",
            leading: { VaultIconTile(mark: .chat) },
            zooming: { door.openSettings(.codes, zoom: .from($0)) }
        )
    }

    // MARK: Row states

    private var loginsRowState: (detail: String?, isFlagged: Bool) {
        if !summary.hasPasscode {
            return ("Needs a passcode on this \(DestinationCopy.device)", true)
        }
        switch summary.logins {
        case .unread:
            return (nil, false)
        case .known(let count, _):
            return (count == 0 ? "None yet. Bring or add them" : "\(count) saved", false)
        case .failed:
            return ("Couldn’t read them. Tap to try again", true)
        }
    }

    private var cardsRowState: (detail: String?, isFlagged: Bool) {
        if !summary.hasPasscode {
            return ("Needs a passcode on this \(DestinationCopy.device)", true)
        }
        switch summary.cards {
        case .unread:
            return (nil, false)
        case .known(let cards, _):
            if cards.count == 0 { return ("None yet", false) }
            if cards.expired > 0 { return ("\(cards.count) saved, \(cards.expired) expired", false) }
            return ("\(cards.count) saved", false)
        case .failed:
            return ("Couldn’t read them. Tap to try again", true)
        }
    }

    private var computerPasswordRowState: (detail: String?, isFlagged: Bool) {
        switch summary.isComputerPasswordSaved {
        case .unread:
            return (nil, false)
        case .known(let isSaved, _):
            return (isSaved ? "Saved, for Unlock and Run once" : "Not saved", false)
        case .failed:
            return ("Couldn’t check. Tap to try again", true)
        }
    }

    private var sitesRowState: (detail: String?, isFlagged: Bool) {
        switch summary.retainedSessions {
        case .unread:
            return (nil, false)
        case .known(let sessions, _):
            return (sessions.isEmpty ? "None" : VaultCopy.plural(sessions.count, "site"), false)
        case .failed(let last, _):
            if let last {
                return (last.isEmpty ? "None" : VaultCopy.plural(last.count, "site"), false)
            }
            if reachability.isOutOfReach {
                return ("Your computer isn’t answering", false)
            }
            return ("Couldn’t check. Tap to try again", true)
        }
    }

    private var onePasswordRowState: (detail: String?, isFlagged: Bool) {
        switch summary.onePassword {
        case .unread:
            return (nil, false)
        case .known(let status, _):
            return onePasswordSummary(status)
        case .failed(let last, _):
            if let last { return onePasswordSummary(last) }
            if reachability.isOutOfReach {
                return ("Your computer isn’t answering", false)
            }
            return ("Couldn’t check. Tap to try again", true)
        }
    }

    private func onePasswordSummary(_ status: VaultOnePassword.Status) -> (detail: String, isFlagged: Bool) {
        guard status.connected else { return ("Not connected", false) }
        if !status.opFound || !status.opSupported {
            return ("Connected, but needs attention", true)
        }
        if let vault = status.vaultName, !vault.isEmpty {
            return ("Connected to \(vault)", false)
        }
        return ("Connected", false)
    }

    private var computerLastKnownDate: Date? {
        [summary.retainedSessions.at, summary.onePassword.at].compactMap(\.self).max()
    }

    private var syncRowState: (detail: String, isFlagged: Bool) {
        guard let compared = summary.compared else {
            return ("Copy to your other devices", false)
        }
        if compared.toDecide > 0 {
            let verb = compared.toDecide == 1 ? "needs" : "need"
            return ("\(compared.toDecide) \(verb) your decision", true)
        }
        let time = VaultCopy.shortTime(compared.at)
        if compared.toCopy > 0 {
            return ("\(compared.toCopy) to copy, checked at \(time)", false)
        }
        return ("All the same, checked at \(time)", false)
    }
}

#if DEBUG
    #Preview("Your Vault") { PrivacyPreview { VaultPage() } }
#endif
