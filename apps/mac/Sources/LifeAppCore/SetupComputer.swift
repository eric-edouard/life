import Foundation

extension Setup {
    public var computerAnswer: String { "Start" }
    // MARK: - Step 1: this Mac

    /// Step 1's answer. Life opens at login by his `openAtLogin` setting, on by default, applied at every launch.
    public func begin() {
        advance()
    }

    /// Retries reading this Mac's hardware specs after an initial `life computer` failure.
    public func retryComputer() async {
        guard !checkingComputer else { return }
        checkingComputer = true
        macReadFailed = false
        defer { checkingComputer = false }
        switch await host.computer() {
        case .success(let computer):
            mac = computer
            macReadFailed = false
            supervisor.report(nil, for: .computer)
        case .failure(let failure):
            macReadFailed = true
            supervisor.report(failure, for: .computer)
        }
    }

}
