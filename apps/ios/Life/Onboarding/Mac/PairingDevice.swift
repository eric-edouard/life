import Darwin
import LifeTransport
import LifeUI
import MacLink
import SwiftUI

enum PairingDevice {
    static let name = "this Mac"
    static let confirm = "Connect this Mac"
    static let connected = "Your thread is ready on this Mac."
    static let retry = "Use another link"
    static let refusal: String? = "Use the app link from Life on your main computer."
    static let pasteLead = "On your main computer, open Life, click this Mac, then Copy app link."
}

/// Only the local socket can start a pairing without a confirmation screen.
struct PairingStart: View {
    let onConnected: () -> Void
    let life: LifeStore
    @Environment(SyncStore.self) private var sync
    @Environment(OnboardingStore.self) private var onboarding
    @State private var checking = true

    var body: some View {
        if checking {
            VStack(spacing: Metrics.Spacing.s) {
                Spinner()
                Text("Connecting to Life…").font(.line).foregroundStyle(Palette.muted)
            }
            .foregroundStyle(Palette.fg)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .task { await connectIfLocal() }
        } else {
            PairPage(onConnected: onConnected, life: life)
        }
    }

    private func connectIfLocal() async {
        defer { checking = false }
        guard !life.isPaired, life.pairOffer == nil else { return }
        await LifeStore.appTokens().pairLocalMacIfFresh(readLink: LocalPairButton.readLink) { url in
            guard !life.isPaired, life.pairOffer == nil, let offer = PairOffer(link: url) else { return }
            offer.isFirst = true
            life.pairOffer = offer
            await offer.run(life: life, sync: sync, onboarding: onboarding)
            if life.pairOffer === offer, life.isPaired { life.pairOffer = nil }
        }
    }
}

struct LocalPairButton: View {
    let life: LifeStore
    @Binding var refusal: String?
    @State private var isConnecting = false

    var body: some View {
        Button(isConnecting ? "Connecting…" : "Connect to this Mac", action: connect)
            .buttonStyle(.pill(.filled))
            .disabled(isConnecting)
    }

    private func connect() {
        guard !isConnecting else { return }
        isConnecting = true
        refusal = nil
        Task {
            defer { isConnecting = false }
            let link = await Self.readLink()
            guard life.pairOffer == nil else { return }
            guard let link, let offer = PairOffer(link: link) else {
                refusal = "Open Life on your main computer. If it’s another Mac, paste its app link here."
                return
            }
            offer.isFirst = !life.isPaired
            life.pairOffer = offer
        }
    }

    /// Whether Life itself runs on this Mac, not a helper: asks for nothing, so no pairing starts.
    @concurrent static func isHostHere() async -> Bool {
        guard let fd = openHost() else { return false }
        close(fd)
        return true
    }

    /// The host's private socket, connected and checked to be this user's own.
    nonisolated private static func openHost() -> Int32? {
        var entry = passwd()
        var result: UnsafeMutablePointer<passwd>?
        var buffer = [CChar](repeating: 0, count: 16384)
        let home = buffer.withUnsafeMutableBufferPointer { bytes -> String? in
            guard getpwuid_r(getuid(), &entry, bytes.baseAddress, bytes.count, &result) == 0,
                result != nil, let directory = entry.pw_dir
            else { return nil }
            return String(cString: directory)
        }
        guard let home else { return nil }
        let path = home + "/Library/Application Support/Life/pairing/mac.sock"
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let length = MemoryLayout<sockaddr_un>.size
        address.sun_len = UInt8(length)
        guard path.utf8CString.count <= MemoryLayout.size(ofValue: address.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8) + [0]) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        var isOurs = false
        defer { if !isOurs { close(fd) } }
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        let size = socklen_t(MemoryLayout<timeval>.size)
        guard setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, size) == 0,
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, size) == 0
        else { return nil }
        let status = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(length)) }
        }
        var user: uid_t = 0
        var group: gid_t = 0
        guard status == 0, getpeereid(fd, &user, &group) == 0, user == getuid() else { return nil }
        isOurs = true
        return fd
    }

    /// The host keeps the local bearer. Only a fresh Mac link crosses this user’s private socket.
    @concurrent fileprivate static func readLink() async -> URL? {
        guard let fd = openHost() else { return nil }
        defer { close(fd) }
        var enabled: Int32 = 1
        guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &enabled, socklen_t(MemoryLayout<Int32>.size)) == 0,
            "pair".withCString({ Darwin.send(fd, $0, 4, 0) }) == 4
        else { return nil }
        var data: [UInt8] = []
        var chunk = [UInt8](repeating: 0, count: 4096)
        while data.count < 8192 {
            let count = recv(fd, &chunk, 4096, 0)
            guard count >= 0 else { return nil }
            if count == 0 { return String(bytes: data, encoding: .utf8).flatMap(URL.init(string:)) }
            data.append(contentsOf: chunk.prefix(count))
        }
        return nil
    }
}
