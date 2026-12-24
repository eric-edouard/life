import CryptoKit
import Foundation
import LifeWire
import UnlockRules

// `life-unlock`: one try at the lock screen, run by Life's server for one Face ID of his on his phone. It checks the
// lock screen, makes a key pair that exists only here, prints `ready <public key>` (or why not, as its last line), reads
// the one sealed password on stdin, and ends by printing its report. Closing stdin before the password ends it.

/// Set by SIGTERM, SIGINT and SIGHUP. Nothing stops in the middle: every step looks at it and clears the field first.
nonisolated(unsafe) private var isSignalled: sig_atomic_t = 0

/// How long the sealed password is waited for: the server closes stdin after a minute.
private let waitSeconds = 65

private func say(_ line: String) {
    print(line)
    fflush(stdout)
}

private func finish(_ report: UnlockReport) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    if let data = try? encoder.encode(report), let line = String(bytes: data, encoding: .utf8) { say(line) }
    exit(0)
}

/// The sealed password, or nil when stdin closes, a signal ends the wait, or nothing came in time.
private func readSealed() -> Data? {
    var sealed = Data()
    var input = pollfd(fd: 0, events: Int16(POLLIN), revents: 0)
    var buffer = [UInt8](repeating: 0, count: UnlockSeal.sealedBytes)
    let until = Date() + Double(waitSeconds)
    while isSignalled == 0, Date() < until {
        guard poll(&input, 1, 1000) > 0 else { continue }
        let got = read(0, &buffer, UnlockSeal.sealedBytes - sealed.count)
        guard got > 0 else { return nil }
        sealed.append(contentsOf: buffer.prefix(got))
        if sealed.count == UnlockSeal.sealedBytes { return sealed }
    }
    return nil
}

// No core file may ever hold the password.
var noCore = rlimit(rlim_cur: 0, rlim_max: 0)
setrlimit(RLIMIT_CORE, &noCore)
for ending in [SIGTERM, SIGINT, SIGHUP] { signal(ending) { _ in isSignalled = 1 } }
signal(SIGPIPE, SIG_IGN)
// Whatever stalls, SIGALRM's own default ends the helper: here before anything is filled, below soon after.
alarm(120)

private let run = UnlockRun(lock: MacLockScreen(), isEnded: { isSignalled != 0 }, finish: finish)
guard run.start() else { exit(0) }
private let key = Curve25519.KeyAgreement.PrivateKey()
say("ready \(key.publicKey.rawRepresentation.base64EncodedString())")
guard let sealed = readSealed(), let password = try? UnlockSeal.open(sealed, with: key) else {
    finish(UnlockReport(outcome: .refused, why: .ended, stage: .shown))
    exit(0)
}
// Past the try's own 30 seconds, its longest lock wait and its longest clear.
alarm(40)
run.unlock(password)
// The time limit reports from its own thread: it ends the process.
dispatchMain()
