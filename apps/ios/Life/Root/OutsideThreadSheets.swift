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
