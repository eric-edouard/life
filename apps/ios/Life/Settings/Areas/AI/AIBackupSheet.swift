import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Who takes over when his usual AI is used up. Chosen on the computer: it decides which company reads his questions.
struct AIBackupSheet: View {
    let close: () -> Void
    @State private var isOpening = false
    /// The computer shows it now.
    @State private var isOpen = false
    @State private var failure: String?
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        let view = settings.value
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let overview = view?.aiOverview {
                let backup = BackupAI(overview, choices: life.agentChoices)
                TakeOverPicture(backup: backup, overview: overview)
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(backup.sentence).font(.titleLight).foregroundStyle(Palette.fg)
                    Text(BackupAI.others).font(.line).foregroundStyle(Palette.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                if let account = backup.account {
                    AIChoiceLine(name: "Who takes over") { value(account.name) }
                    if let model = backup.model { AIChoiceLine(name: "Model") { value(model) } }
                }
                if let room = backup.room { SettingsNoteLine(text: room) }
                choose(isChosen: backup.account != nil, canOpen: view?.macStep("agents")?.canOpen == true)
            } else if view != nil {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .sheetScroll { SheetHeader(title: "Backup AI", close: close) }
        .fittedSheet()
    }

    private func value(_ words: String) -> some View {
        Text(words).font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.trailing)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func choose(isChosen: Bool, canOpen: Bool) -> some View {
        if canOpen, !isOpen {
            ActionPill(
                isCompact: false, title: isChosen ? "Change on your computer" : "Choose on your computer",
                isBusy: isOpening, loadingTitle: "Opening on your computer", action: openOnComputer
            )
            .disabled(life.isOutOfReach)
        } else {
            SettingsNoteLine(
                text: isOpen
                    ? "AI accounts is open on your computer. Choose there who takes over."
                    : "Choose it in AI accounts on your computer.")
        }
        SettingsFailure(text: failure)
    }

    private func openOnComputer() {
        guard !isOpening else { return }
        (isOpening, failure) = (true, nil)
        Task {
            let why = await life.openMacSetupStep("agents")
            Motion.animate { (isOpening, isOpen, failure) = (false, why == nil, why) }
        }
    }
}

/// The used-up account handing over to the one that takes over; a pause where nobody does.
private struct TakeOverPicture: View {
    let backup: BackupAI
    let overview: AIAccountsOverview

    var body: some View {
        let goesOn = backup.unused == nil && backup.account != nil
        HStack(spacing: Metrics.Spacing.l) {
            disc(backup.usual).opacity(Metrics.Opacity.faded)
            Capsule().fill(goesOn ? Palette.ok : Palette.line)
                .frame(width: Metrics.Settings.relayLine, height: Metrics.Spacing.compact)
            if goesOn {
                disc(backup.account)
            } else {
                Glyph(.pause, size: Metrics.Spacing.xl).foregroundStyle(Palette.muted)
                    .frame(width: Metrics.Settings.flowMark, height: Metrics.Settings.flowMark)
                    .background(Palette.tint, in: .circle)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, Metrics.Spacing.s)
        .motion(Motion.standard, value: goesOn)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(backup.spoken)
        .accessibilityAddTraits(.isImage)
    }

    private func disc(_ account: BackupAI.Account?) -> some View {
        let name = account?.name ?? "AI"
        return ProductTile(
            product: account?.id.flatMap { overview.product(ofAccount: $0, named: name) }
                ?? KnownProduct(appName: name),
            name: name, size: Metrics.Settings.flowMark, isRound: true)
    }
}

#if DEBUG
    #Preview("Backup") { AIPreview.showing(.normal) { AIBackupSheet(close: { /* made up */  }) } }
    #Preview("Backup, dark") {
        AIPreview.showing(.normal) { AIBackupSheet(close: { /* made up */  }) }.preferredColorScheme(.dark)
    }
    #Preview("Backup, both used up") { AIPreview.showing(.bothUsedUp) { AIBackupSheet(close: { /* made up */  }) } }
    #Preview("Backup, long names") { AIPreview.showing(.long) { AIBackupSheet(close: { /* made up */  }) } }
    #Preview("Backup, nobody") { AIPreview.showing(.unknown) { AIBackupSheet(close: { /* made up */  }) } }
    #Preview("Backup, not read yet") { AIPreview.showing(.empty) { AIBackupSheet(close: { /* made up */  }) } }
    #Preview("Backup, largest text") {
        AIPreview.showing(.normal) { AIBackupSheet(close: { /* made up */  }) }.dynamicTypeSize(.accessibility5)
    }
#endif
