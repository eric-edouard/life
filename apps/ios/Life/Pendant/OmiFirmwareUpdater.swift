import Capture
import Foundation
import PendantProtocol
import iOSMcuManagerLibrary

extension OmiFirmwareUpdater {
    /// The updater over MCUmgr and the image the app carries (`OmiFirmware/`); Kit's `OmiFirmwareUpdater` runs it.
    static func live() -> OmiFirmwareUpdater {
        OmiFirmwareUpdater(image: bundled) { try McuManagerOmiUpload(peripheral: $0, image: $1) }
    }

    /// The image the app carries, `nil` if its file is missing or unreadable (never offered then).
    static let bundled: (url: URL, header: MCUbootImage)? = {
        guard let url = Bundle.main.url(forResource: "omi-cv1-3.0.26", withExtension: "bin") else { return nil }
        do {
            guard let image = MCUbootImage(try Data(contentsOf: url)) else { return nil }
            return (url, image)
        } catch {
            return nil
        }
    }()
}

/// MCUmgr's firmware upgrade over its own Bluetooth link, configured as Omi's app (`firmware_mixin.dart`): the image
/// confirmed, its app settings erased (Life sets the clock on every sync), then the Omi reset. Its MCUboot overwrites
/// the old image, so testing first would mean nothing and add a reconnect that can fail after a good install.
final class McuManagerOmiUpload: OmiImageUpload {
    private let transport: McuMgrBleTransport
    private let manager: FirmwareUpgradeManager
    private let package: McuMgrPackage
    private let relay: Relay

    init(peripheral: UUID, image: URL) throws {
        package = try McuMgrPackage(from: image)
        transport = McuMgrBleTransport(peripheral)
        relay = Relay()
        manager = FirmwareUpgradeManager(transport: transport, delegate: relay)
    }

    func start() -> AsyncStream<OmiUpdateEvent> {
        let configuration = FirmwareUpgradeConfiguration(
            estimatedSwapTime: 0, eraseAppSettings: true, upgradeMode: .confirmOnly)
        manager.start(package: package, using: configuration)
        return relay.events
    }

    func cancel() {
        manager.cancel()
        transport.close()
    }

    /// The manager's delegate, apart so it exists before the manager holds it weakly.
    private final class Relay: FirmwareUpgradeDelegate {
        let events: AsyncStream<OmiUpdateEvent>
        nonisolated private let continuation: AsyncStream<OmiUpdateEvent>.Continuation

        init() { (events, continuation) = AsyncStream.makeStream() }

        nonisolated func upgradeDidStart(controller: any FirmwareUpgradeController) {}

        nonisolated func upgradeStateDidChange(
            from previousState: FirmwareUpgradeState, to newState: FirmwareUpgradeState
        ) {
            switch newState {
            case .confirm, .eraseAppSettings, .reset: continuation.yield(.uploaded)
            default: break
            }
        }

        nonisolated func upgradeDidComplete() {
            continuation.yield(.uploaderEnded(failed: false))
            continuation.finish()
        }

        nonisolated func upgradeDidFail(inState state: FirmwareUpgradeState, with error: any Error) {
            continuation.yield(.uploaderEnded(failed: true))
            continuation.finish()
        }

        nonisolated func upgradeDidCancel(state: FirmwareUpgradeState) {
            continuation.yield(.uploaderEnded(failed: true))
            continuation.finish()
        }

        nonisolated func uploadProgressDidChange(bytesSent: Int, imageSize: Int, timestamp: Date) {
            continuation.yield(.sent(bytes: bytesSent, of: imageSize))
        }
    }
}
