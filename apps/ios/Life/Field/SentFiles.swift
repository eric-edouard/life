import LifeWire
import LifeUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct SentFiles: View {
    let files: [ThreadFile]

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(files) { SentFileTile(file: $0, siblings: files) }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .defaultScrollAnchor(.trailing)
        .fixedSize(horizontal: files.count < 3, vertical: false)
    }
}
