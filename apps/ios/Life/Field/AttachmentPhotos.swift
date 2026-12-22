import LifeUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A fresh, bounded selection for each presentation. Files and Cancel stay outside the Photos service.
struct AttachmentPhotos: View {
    let limit: Int
    let finish: ([AskAttachment]) -> Void
    @State private var selection: [PhotosPickerItem] = []
    @Environment(OutsideThreadDoor.self) private var door
    @State private var reading: Task<Void, Never>?
    @State private var problem: String?
    @State private var partial: [AskAttachment] = []
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            // First in the sheet, with nothing over it: the picker draws its own header, and one more would double it.
            picker
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if let problem {
                    Text(problem).font(.line).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    if !partial.isEmpty {
                        Button("Add \(partial.count) available") { finish(partial) }
                            .buttonStyle(.pill(.quiet, size: .row))
                    }
                }
                // At accessibility sizes three pills on a row would break their words: Add takes its own.
                if size.isAccessibilitySize {
                    addPill
                    HStack(spacing: Metrics.Spacing.s) { otherPills }
                } else {
                    HStack(spacing: Metrics.Spacing.s) {
                        otherPills
                        addPill
                    }
                }
            }
            .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
        }
        .presentationDragIndicator(.visible)
        // The system's default sheet is clear glass: the thread and its composer would show through the photos. The
        // picker is drawn by the Photos service on the system's own ground, so the sheet takes that one, not Life's.
        .presentationBackground(Color(uiColor: .systemBackground))
        .onDisappear { reading?.cancel() }
    }

    @ViewBuilder private var otherPills: some View {
        Button(PhoneCopy.cancel) { cancel() }
            .buttonStyle(.pill(.quiet, isCompactWidth: true))
        Button("Files") { chooseFiles() }
            .buttonStyle(.pill(.quiet, isCompactWidth: true))
            .disabled(reading != nil)
            .accessibilityLabel("Choose from Files")
    }

    private var addPill: some View {
        Button(selection.isEmpty ? GlanceCopy.add : "\(GlanceCopy.add) \(selection.count)") { loadSelection() }
            .buttonStyle(.pill(.filled, isBusy: reading != nil))
            .disabled(selection.isEmpty)
            .accessibilityIdentifier("photos.add")
    }

    private var picker: some View {
        PhotosPicker(
            selection: $selection, maxSelectionCount: limit, selectionBehavior: .continuousAndOrdered,
            matching: .images
        ) { Text(PhoneCopy.photos) }
        .photosPickerStyle(.inline)
        .photosPickerDisabledCapabilities(.selectionActions)
        .photosPickerAccessoryVisibility(.hidden, edges: .bottom)
        // The picker numbers each pick in white on the tint: Life's cream would hide it in dark.
        .tint(Palette.switchOn)
        .disabled(reading != nil)
        .onChange(of: selection) { clearProblem() }
    }

    private func chooseFiles() {
        door.open(
            .filesPicker(types: [.image]) { result in
                switch result {
                case .success(let urls):
                    guard urls.count <= limit else {
                        clearProblem()
                        problem = "Choose up to \(limit) images from Files."
                        return
                    }
                    load(count: urls.count) { await AskAttachment.files(at: urls) }
                case .failure:
                    clearProblem()
                    problem = "Couldn’t open those files. Choose again."
                }
            })
    }

    private func cancel() {
        reading?.cancel()
        finish([])
    }

    private func clearProblem() {
        problem = nil
        partial = []
    }

    private func loadSelection() {
        let items = Array(selection.prefix(limit))
        load(count: items.count) { await AskAttachment.photos(items) }
    }

    private func load(count: Int, read: @escaping @MainActor () async -> [AskAttachment]) {
        guard reading == nil, count > 0 else { return }
        clearProblem()
        reading = Task {
            let photos = await read()
            guard !Task.isCancelled else { return }
            reading = nil
            if photos.count == count {
                finish(photos)
            } else {
                partial = photos
                problem = "Loaded \(photos.count) of \(count). Choose again or use Files."
            }
        }
    }
}
