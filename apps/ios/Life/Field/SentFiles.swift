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
        let tiles = HStack(spacing: Metrics.Spacing.s) {
            ForEach(files) { SentFileTile(file: $0, siblings: files, source: source) }
        }
        ViewThatFits(in: .horizontal) {
            tiles
            ScrollView(.horizontal) {
                tiles
            }
            .scrollIndicators(.hidden)
            .scrollClipDisabled()
            .defaultScrollAnchor(.trailing)
        }
    }
}
