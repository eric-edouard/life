import SwiftUI
import UIKit

/// What stands on a screen, by name, so a flow can prove an action moved nothing (`FlowTest.nothingMoves`). Its frame is
/// read as drawn on every display frame, never from layout: a layout that ends where it began hides the jump between.
/// Only a test build that records keeps a mark (`StillnessRecorder`); elsewhere it is the view itself.
extension View {
    @ViewBuilder public func stands(as name: @autoclosure () -> String) -> some View {
        #if DEBUG
            if StillnessRecorder.isOn {
                background { StandingMark(name: name()).accessibilityHidden(true) }
            } else {
                self
            }
        #else
            self
        #endif
    }
}

#if DEBUG
    private struct StandingMark: UIViewRepresentable {
        let name: String

        func makeUIView(context: Context) -> StandingView { StandingView() }
        func updateUIView(_ view: StandingView, context: Context) { view.name = name }
    }

    /// Clear, takes no touch: only where it is matters.
    final class StandingView: UIView {
        var name = ""

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            StillnessRecorder.shared?.marks.add(self)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        /// Where it is drawn in its window now, mid-animation included, and how opaque; nil when it is not drawn.
        fileprivate var drawn: (frame: CGRect, opacity: Float)? {
            guard let window, let shown = layer.presentation(), let root = window.layer.presentation() else {
                return nil
            }
            var (opacity, above): (Float, CALayer?) = (1, layer)
            while let layer = above {
                if layer.isHidden { return nil }
                opacity *= (layer.presentation() ?? layer).opacity
                above = layer.superlayer
            }
            let frame = shown.convert(shown.bounds, to: root)
            guard opacity > 0.01, frame.height > 0, frame.intersects(root.bounds) else { return nil }
            return (frame, opacity)
        }
    }

    /// Writes one line per display frame on which a mark changed, and one a second while none does: `{"t": seconds, "m": {"name": [[x, y, w, h, opacity]]}}`.
    @MainActor public final class StillnessRecorder: NSObject {
        public private(set) static var shared: StillnessRecorder?
        public private(set) static var isOn = false
        fileprivate let marks = NSHashTable<StandingView>.weakObjects()
        private let file: FileHandle
        private var last: [String: [[Double]]] = [:]
        private var written: CFTimeInterval = 0
        private var link: CADisplayLink?

        /// Before the first screen draws: records every mark into `file` until the app ends.
        public static func start(into file: URL) {
            FileManager.default.createFile(atPath: file.path, contents: nil)
            guard shared == nil, let handle = FileHandle(forWritingAtPath: file.path) else { return }
            shared = StillnessRecorder(handle)
            isOn = true
        }

        private init(_ file: FileHandle) {
            self.file = file
            super.init()
            let link = CADisplayLink(target: self, selector: #selector(frame))
            link.add(to: .main, forMode: .common)
            self.link = link
        }

        @objc private func frame(_ link: CADisplayLink) {
            var now: [String: [[Double]]] = [:]
            for mark in marks.allObjects where !mark.name.isEmpty {
                guard let (at, opacity) = mark.drawn else { continue }
                now[mark.name, default: []].append(
                    [at.minX, at.minY, at.width, at.height, CGFloat(opacity)].map {
                        (Double($0) * 100).rounded() / 100
                    })
            }
            guard now != last || link.timestamp - written >= 1 else { return }
            (last, written) = (now, link.timestamp)
            do {
                try file.write(
                    contentsOf: JSONSerialization.data(withJSONObject: ["t": link.timestamp, "m": now]) + [0x0A])
            } catch { assertionFailure("frame not recorded: \(error)") }
        }
    }
#endif
