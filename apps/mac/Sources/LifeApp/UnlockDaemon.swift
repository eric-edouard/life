import ApplicationServices
import Darwin
import Foundation
import IOKit
import IOKit.pwr_mgt
import Security
import SystemConfiguration
import UnlockRules

/// Root LaunchDaemon (`Contents/MacOS/Life --unlock-daemon`, registered via `SMAppService.daemon`) that posts
/// `.cghidEventTap` reveal/return events past macOS's Lock Screen Secure Event Input under `app.life.mac`'s own
/// TCC identity. Never receives text or passwords.
enum UnlockDaemon {
    // 'a' (US) / 'q' (AZERTY): unhides Touch ID field, never activates buttons
    private static let letterKey: CGKeyCode = 0x00
    private static let deleteKey: CGKeyCode = 0x33
    private static let returnKey: CGKeyCode = 0x24

    private static func copySelfRequirementData() -> Data? {
        var selfCode: SecCode?
        guard SecCodeCopySelf([], &selfCode) == errSecSuccess, let selfCode else { return nil }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(selfCode, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
        var requirement: SecRequirement?
        guard SecCodeCopyDesignatedRequirement(staticCode, [], &requirement) == errSecSuccess,
            let requirement
        else { return nil }
        var data: CFData?
        guard SecRequirementCopyData(requirement, [], &data) == errSecSuccess, let data else { return nil }
        return data as Data
    }

    private static func copyDesignatedRequirement(atPath path: String) -> SecRequirement? {
        var staticCode: SecStaticCode?
        let url = URL(fileURLWithPath: path) as CFURL
        guard SecStaticCodeCreateWithPath(url, [], &staticCode) == errSecSuccess,
            let staticCode
        else { return nil }
        var requirement: SecRequirement?
        guard SecCodeCopyDesignatedRequirement(staticCode, [], &requirement) == errSecSuccess else { return nil }
        return requirement
    }

    static func run() -> Never {
        var noCore = rlimit(rlim_cur: 0, rlim_max: 0)
        setrlimit(RLIMIT_CORE, &noCore)
        signal(SIGPIPE, SIG_IGN)

        let executablePath = Bundle.main.executablePath ?? CommandLine.arguments.first ?? ""
        let startupIdentity = UnlockDaemonProtocol.BinaryIdentity.capture(atPath: executablePath)
        let helperPath = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/life-unlock").path
        guard let selfReqData = copySelfRequirementData(),
            let helperReq = copyDesignatedRequirement(atPath: helperPath)
        else { exit(1) }

        let dir = UnlockDaemonConstants.socketDirectory
        let path = UnlockDaemonConstants.socketPath
        _ = mkdir(dir, 0o755)
        var dirStat = stat()
        guard lstat(dir, &dirStat) == 0,
            UnlockDaemonProtocol.isSafeSocketDirectory(mode: dirStat.st_mode, uid: dirStat.st_uid)
        else { exit(1) }
        chmod(dir, 0o755)
        unlink(path)

        let serverFD = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard serverFD >= 0 else { exit(1) }
        guard bindAndListenUnixSocket(serverFD, path: path) else {
            Darwin.close(serverFD)
            exit(1)
        }
        chmod(path, 0o666)

        let shutdown: @Sendable () -> Never = {
            Darwin.close(serverFD)
            unlink(path)
            exit(0)
        }

        let signals = [SIGTERM, SIGINT].map { sig in
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .global(qos: .userInitiated))
            source.setEventHandler { shutdown() }
            source.activate()
            signal(sig, SIG_IGN)
            return source
        }

        let requestLock = NSLock()
        let checkRefresh: @Sendable () -> Void = {
            guard let startupIdentity else { return }
            let current = UnlockDaemonProtocol.BinaryIdentity.capture(atPath: executablePath)
            let replaced = UnlockDaemonProtocol.isBinaryReplaced(startup: startupIdentity, current: current) {
                verifyOnDiskCodeSignature(atPath: executablePath, requirementData: selfReqData)
            }
            if replaced {
                requestLock.lock()
                shutdown()
            }
        }

        let refreshTimer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        refreshTimer.schedule(deadline: .now() + .seconds(5), repeating: .seconds(5), leeway: .seconds(1))
        refreshTimer.setEventHandler { checkRefresh() }
        refreshTimer.resume()

        withExtendedLifetime((signals, refreshTimer)) {
            while true {
                let clientFD = Darwin.accept(serverFD, nil, nil)
                if clientFD < 0 {
                    if errno == EINTR { continue }
                    if errno == EBADF || errno == EINVAL { break }
                    continue
                }
                requestLock.withLock {
                    handleOneConnection(clientFD, requirement: helperReq)
                }
                // Check for a Sparkle replacement only after finishing and closing the in-flight request.
                checkRefresh()
            }
        }
        shutdown()
    }

    private static func handleOneConnection(_ fd: Int32, requirement: SecRequirement) {
        defer { Darwin.close(fd) }
        configureSocketTimeouts(fd)

        guard let peerUID = authenticatedPeerUID(fd, requirement: requirement) else { return }
        guard let line = readLine(fd, maxBytes: UnlockDaemonConstants.maxLineBytes),
            let action = UnlockDaemonProtocol.parseRequest(line)
        else {
            _ = writeAll(fd, data: UnlockDaemonProtocol.encodeReply(ok: false))
            return
        }
        guard isConsoleLocked(for: peerUID) else {
            _ = writeAll(fd, data: UnlockDaemonProtocol.encodeReply(ok: false))
            return
        }
        perform(action)
        _ = writeAll(fd, data: UnlockDaemonProtocol.encodeReply(ok: true))
    }

    private static func isConsoleLocked(for uid: uid_t) -> Bool {
        let root = IORegistryGetRootEntry(kIOMainPortDefault)
        defer { IOObjectRelease(root) }
        let users =
            IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?
            .takeRetainedValue() as? [[String: Any]] ?? []
        guard
            let mine = users.first(where: {
                ($0["kCGSSessionUserIDKey"] as? Int) == Int(uid)
                    && ($0["kCGSSessionOnConsoleKey"] as? Bool) == true
            })
        else { return false }
        return mine["CGSSessionScreenIsLocked"] as? Bool == true
    }

    private static func perform(_ action: UnlockDaemonAction) {
        switch action {
        case .reveal:
            var id = IOPMAssertionID(0)
            _ = IOPMAssertionDeclareUserActivity("Life: unlocking" as CFString, kIOPMUserActiveLocal, &id)
            postKey(letterKey)
            usleep(80_000)
            postKey(deleteKey)
        case .pressReturn:
            postKey(returnKey)
        }
    }

    /// Root LaunchDaemon has no Aqua session, so `keyboardEventSource: nil` is required for `.cghidEventTap`.
    private static func postKey(_ keyCode: CGKeyCode) {
        for isDown in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: isDown) else { return }
            event.flags = []
            event.post(tap: .cghidEventTap)
            usleep(15_000)
        }
    }

    private static func authenticatedPeerUID(_ fd: Int32, requirement: SecRequirement) -> uid_t? {
        var token = audit_token_t()
        var len = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &len) == 0,
            len == socklen_t(MemoryLayout<audit_token_t>.size)
        else { return nil }

        var peerUID: uid_t = 0
        var peerGID: gid_t = 0
        guard getpeereid(fd, &peerUID, &peerGID) == 0,
            peerUID == audit_token_to_euid(token)
        else { return nil }

        var consoleUID: uid_t = 0
        let consoleUser = SCDynamicStoreCopyConsoleUser(nil, &consoleUID, nil) as String?
        guard UnlockDaemonProtocol.isAuthorizedPeerUID(peerUID, consoleUID: consoleUID, consoleUser: consoleUser) else {
            return nil
        }

        let tokenData = withUnsafeBytes(of: &token) { Data($0) }
        var peerCode: SecCode?
        let attrs = [kSecGuestAttributeAudit: tokenData] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &peerCode) == errSecSuccess,
            let peerCode,
            SecCodeCheckValidity(peerCode, [], requirement) == errSecSuccess
        else { return nil }
        return peerUID
    }

    private static func verifyOnDiskCodeSignature(atPath path: String, requirementData: Data) -> Bool {
        var requirement: SecRequirement?
        guard SecRequirementCreateWithData(requirementData as CFData, [], &requirement) == errSecSuccess,
            let requirement
        else { return false }
        var staticCode: SecStaticCode?
        let url = URL(fileURLWithPath: path) as CFURL
        guard SecStaticCodeCreateWithPath(url, [], &staticCode) == errSecSuccess,
            let staticCode
        else { return false }
        return SecStaticCodeCheckValidity(staticCode, [], requirement) == errSecSuccess
    }
}

private func configureSocketTimeouts(_ fd: Int32) {
    var nosigpipe: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &nosigpipe, socklen_t(MemoryLayout<Int32>.size))
    var timeout = timeval(tv_sec: UnlockDaemonConstants.ioTimeoutSeconds, tv_usec: 0)
    _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
}

private func makeUnixAddr(_ path: String) -> sockaddr_un? {
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard path.utf8.count < maxLen else { return nil }
    _ = withUnsafeMutablePointer(to: &addr.sun_path.0) { ptr in
        path.withCString { strncpy(ptr, $0, maxLen - 1) }
    }
    return addr
}

private func bindAndListenUnixSocket(_ fd: Int32, path: String) -> Bool {
    guard var addr = makeUnixAddr(path) else { return false }
    let bound = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) == 0
        }
    }
    return bound && Darwin.listen(fd, 4) == 0
}

private func writeAll(_ fd: Int32, data: Data) -> Bool {
    data.withUnsafeBytes { raw -> Bool in
        guard let base = raw.baseAddress else { return false }
        var offset = 0
        while offset < data.count {
            let sent = Darwin.send(fd, base.advanced(by: offset), data.count - offset, 0)
            if sent > 0 {
                offset += sent
            } else if sent < 0 && errno == EINTR {
                continue
            } else {
                return false
            }
        }
        return true
    }
}

/// Reads at most one `\n`-terminated line up to `maxBytes` (excluding `\n`). Returns nil on EOF, timeout, or overflow.
private func readLine(_ fd: Int32, maxBytes: Int) -> Data? {
    var buffer = Data()
    buffer.reserveCapacity(64)
    var byte: UInt8 = 0
    while buffer.count <= maxBytes {
        let got = Darwin.read(fd, &byte, 1)
        if got == 1 {
            if byte == 0x0A { return buffer }
            buffer.append(byte)
        } else if got < 0 && errno == EINTR {
            continue
        } else {
            return nil
        }
    }
    return nil
}
