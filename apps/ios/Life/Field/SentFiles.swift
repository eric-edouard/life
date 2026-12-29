import LifeWire
import LifeUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct SentFiles: View {
    enum Source {
        case ask
        case pluginChat(@MainActor (ThreadFile) async -> UIImage?)

        var isAsk: Bool {
            if case .ask = self { return true }
            return false
        }
    }

    let files: [ThreadFile]
    var source: Source = .ask

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(files) { SentFileTile(file: $0, siblings: files, source: source) }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .defaultScrollAnchor(.trailing)
        .fixedSize(horizontal: files.count < 3, vertical: false)
    }
}
