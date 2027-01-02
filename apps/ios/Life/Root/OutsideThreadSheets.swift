import LifeSettingsMeta
import LifeUI
import LifeWire
import SwiftUI
import UIKit

struct PluginAnnotationSheet: View {
    let annotation: PluginAnnotation
    let isOutOfReach: Bool
    let proposeAction: () async throws -> PluginActionProposalResponse
    @Environment(\.dismiss) private var dismiss
    @State private var isSubmitting = false
    @State private var isProposed = false
    @State private var failure: String?

    init(
        annotation: PluginAnnotation,
        isOutOfReach: Bool,
        propose: @escaping () async throws -> PluginActionProposalResponse
    ) {
        (self.annotation, self.isOutOfReach, self.proposeAction) = (annotation, isOutOfReach, propose)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Caps("Plugin")
                    Text(annotation.pluginId).font(.meta).foregroundStyle(Palette.muted)
                }
                if let detail = annotation.detail, !detail.isEmpty {
                    MarkdownView(text: detail, isAnswer: true)
                        .textSelection(.enabled)
                }
                if let action = annotation.action {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        if isProposed {
                            Text("Card ready")
                                .font(.body15)
                                .foregroundStyle(Palette.ok)
                        } else {
                            Button(action.label) { propose() }
                                .buttonStyle(.pill(.filled, isBusy: isSubmitting))
                                .disabled(isOutOfReach || isSubmitting)
                        }
                        if let failure {
                            Text(failure)
                                .font(.meta)
                                .foregroundStyle(Palette.flag)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.m)
        }
        .navigationTitle(annotation.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { CloseItem { dismiss() } }
        .sheetStack()
    }

    private func propose() {
        guard !isSubmitting else { return }
        isSubmitting = true
        failure = nil
        Task {
            do {
                _ = try await proposeAction()
                isProposed = true
            } catch {
                failure = error.localizedDescription
            }
            isSubmitting = false
        }
    }
}

/// The system camera, taking one photo.
struct CameraPicker: UIViewControllerRepresentable {
    let taken: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_: UIImagePickerController, context _: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(taken: taken) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let taken: (UIImage?) -> Void
        init(taken: @escaping (UIImage?) -> Void) { self.taken = taken }

        func imagePickerController(
            _: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            taken(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_: UIImagePickerController) { taken(nil) }
    }
}

extension View {
    /// When to be reminded of what a card's ✕ puts off: the system's own menu, out of that ✕. Presented from here,
    /// the one file that draws over anything.
    func putAwayMenu(
        _ title: String, isOpen: Binding<Bool>, choose: @escaping (SettingsReminders.Choice) -> Void
    ) -> some View {
        confirmationDialog(title, isPresented: isOpen, titleVisibility: .visible) {
            ForEach(SettingsReminders.Choice.allCases, id: \.self) { choice in
                Button(choice.words) { choose(choice) }.accessibilityIdentifier(AID.settingsPutAway("\(choice)"))
            }
            // Without a role: a menu out of a button leaves a cancel role out, and Cancel is drawn.
            Button(PhoneCopy.cancel) { /* the system closes it */  }
        }
    }

    /// Which maps app opens an address tapped in a chat: the system's own menu.
    func mapsMenu(_ address: Binding<String?>, opens: [MapsApp], open: @escaping (MapsApp, String) -> Void) -> some View
    {
        confirmationDialog(
            address.wrappedValue ?? "",
            isPresented: Binding(get: { address.wrappedValue != nil }, set: { if !$0 { address.wrappedValue = nil } }),
            titleVisibility: .visible, presenting: address.wrappedValue
        ) { address in
            ForEach(opens, id: \.self) { app in Button("Open in \(app.name)") { open(app, address) } }
            Button(PhoneCopy.cancel, role: .cancel) { /* the system closes it */  }
        }
    }
}

extension ModalLevel {
    @ViewBuilder func sheetPage(_ what: OutsideThread) -> some View {
        switch what {
        case .settings(let route): settingsSheetPage(route)
        case .computer(let route): computerSheetPage(route)
        case .pendant(let route): pendantSheetPage(route)
        case .vault(let route): vaultSheetPage(route)
        case .messaging(let route): messagingSheetPage(route)
        case .plugin(let route): pluginSheetPage(route)
        case .mediaPicker(.camera(let picked)):
            CameraPicker { image in
                door.closeModal(from: level)
                if let image { picked(image) }
            }
            .ignoresSafeArea()
        case .pairOtherOptions:
            PairOtherOptionsSheet { door.closeModal(from: level) }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(Palette.sheet)
        case .ask, .matter, .matterHistory, .profile, .project, .file, .artifact, .confirm, .mediaPicker:
            EmptyView()
        }
    }

    @ViewBuilder private func settingsSheetPage(_ route: SettingsRoute) -> some View {
        switch route {
        case .root(let initial): SettingsScreen(initial: initial)
        case .info(let info): SettingInfoSheet(info: info)
        case .voiceLanguages(let languages):
            VoiceLanguageSheet(languages: languages) { door.closeModal(from: level) }
        case .detail(let detail): SettingDetailSheet(detail: detail) { door.closeModal(from: level) }
        case .finishAtComputer(let step): FinishAtComputerSheet(step: step) { door.closeModal(from: level) }
        case .waiting: SettingsWaitingSheet { door.closeModal(from: level) }
        case .reachComputer: ReachSheet { door.closeModal(from: level) }
        case .setupStep(let opening): SetupStepSheet(opening: opening) { door.closeModal(from: level) }
        case .aiSheet(let sheet): AISheetView(sheet: sheet) { door.closeModal(from: level) }
        case .ownWords(let own): OwnWordsSheet(own: own) { door.closeModal(from: level) }
        case .savedWords(let words, let ref):
            SavedWordsSheet(words: words, ref: ref, api: life.api, removed: searchHistory.forgetAll) {
                door.closeModal(from: level)
            }
        case .privacySheet(let sheet): PrivacySheetView(sheet: sheet) { door.closeModal(from: level) }
        case .phoneSheet(let sheet): PhoneSheetView(sheet: sheet) { door.closeModal(from: level) }
        case .ask(let ask): SettingsAskScreen(ask: ask) { door.closeModal(from: level) }
        case .gallery:
            #if DEBUG
                CatalogView { door.closeModal(from: level) }
            #else
                EmptyView()
            #endif
        case .page: EmptyView()
        }
    }

    @ViewBuilder private func computerSheetPage(_ route: ComputerRoute) -> some View {
        switch route {
        case .sleepNow(let slept): ComputerSleepSheet(slept: slept) { door.closeModal(from: level) }
        case .encryption: EncryptionSheet(life: life) { door.closeModal(from: level) }
        case .backup: BackupSheet { door.closeModal(from: level) }
        case .unlock: UnlockSheet { door.closeModal(from: level) }
        case .speechModels: SpeechModelsSheet { door.closeModal(from: level) }
        case .screen(let presentation):
            ComputerScreenPage(
                api: life.api,
                presentation: presentation,
                answerRequest: { request, onState in
                    await life.answerOnComputerScreen(request, for: life.pairedLife, settled: onState)
                },
                refreshItems: { await life.refreshItemsChecked(onlyNews: true) }
            ) { door.closeModal(from: level) }
        case .browserTurn(let presentation):
            CheckoutTurnHost(
                presentation: presentation,
                paired: life.pairedLife,
                savedCards: BrowserTurnSavedCards(
                    saved: vault.savedCards, additions: { vault.additions }, now: life.now),
                handoff: { try await life.handoffBrowserTurn(of: presentation.card, for: $0) },
                send: { try await life.browserTurn($0, for: $1) },
                stream: { try await life.streamBrowserTurn(of: presentation.card, viewport: $0, for: $1, hear: $2) },
                sendCard: { await life.fillBrowserTurnCard($0, for: $1) },
                answerRequest: { request, paired, onState in
                    await life.answerOnComputerScreen(request, for: paired, settled: onState)
                },
                close: { door.closeModal(from: level) }
            )
        case .checkoutPage(let url): SafariPage(url: url) { door.closeModal(from: level) }
        }
    }

    @ViewBuilder private func pendantSheetPage(_ route: PendantRoute) -> some View {
        switch route {
        case .detail(let sheet): PendantSheetView(sheet: sheet) { door.closeModal(from: level) }
        case .pair: PairPendantSheet().sheetStack()
        case .lightGuide: LightGuide().sheetStack()
        case .replace:
            ReplaceSheet {
                door.closeModal(from: level)
                door.open(.pendant(.pair), zoom: .system)
            }
            .sheetStack()
        case .ownerVoiceClips(let presentation):
            OwnerVoiceClipsSheet(presentation: presentation) { door.closeModal(from: level) }
                .sheetStack()
        case .voiceNamePicker(let presentation):
            VoiceNamePickerSheet(presentation: presentation) { door.closeModal(from: level) }
        case .home: EmptyView()
        }
    }

    @ViewBuilder private func vaultSheetPage(_ route: VaultRoute) -> some View {
        switch route {
        case .loginSources: LoginSourcesSheet { door.closeModal(from: level) }
        case .vaultSync: VaultSyncSheet { door.closeModal(from: level) }
        case .loginSource(let source): LoginSourceSheet(source: source) { door.closeModal(from: level) }
        case .loginImport(let run):
            LoginImportSheet(
                run: run, savedLogins: vault.savedLogins, savedCards: vault.savedCards,
                onSaved: { vault.additions += 1 }
            ) { door.closeModal(from: level) }
            .id(ObjectIdentifier(run))
        case .addCard:
            AddCardSheet(savedCards: vault.savedCards, now: life.now, onSaved: { vault.additions += 1 }) {
                door.closeModal(from: level)
            }
        case .addLogin:
            AddLoginSheet(savedLogins: vault.savedLogins, onSaved: { vault.additions += 1 }) {
                door.closeModal(from: level)
            }
        }
    }

    @ViewBuilder private func messagingSheetPage(_ route: MessagingRoute) -> some View {
        switch route {
        case .messageVersions(let message): MessageVersionsSheet(message: message).fittedSheet()
        case .forward(let presentation):
            ForwardSheet(presentation: presentation, refreshIntegrations: life.refreshIntegrations) {
                door.closeModal(from: level)
            }
        case .sendRecovery(let recovery): SendRecoverySheet(recovery: recovery) { door.closeModal(from: level) }
        case .archivedChats, .chatPage, .draftLanding, .chatInfo: EmptyView()
        }
    }

    @ViewBuilder private func pluginSheetPage(_ route: PluginRoute) -> some View {
        switch route {
        case .leaveChat(let session, let keep):
            LeavePluginChat(session: session, close: { door.closeModal(from: level) }, keep: keep)
        case .annotation(let annotation):
            PluginAnnotationSheet(
                annotation: annotation,
                isOutOfReach: life.isOutOfReach,
                propose: { try await life.proposePluginAction(annotation) }
            ).fittedSheet()
        case .chat: EmptyView()
        }
    }
}
