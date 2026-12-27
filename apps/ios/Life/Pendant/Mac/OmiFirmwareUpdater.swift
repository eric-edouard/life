import Capture

extension OmiFirmwareUpdater {
    static func live() -> OmiFirmwareUpdater {
        OmiFirmwareUpdater(image: nil) { _, _ in throw CancellationError() }
    }
}
