import LifeOnboarding
import LifeTransport
import LifeWire
import MacLink

/// How a sign-in on this phone ended.
enum PhoneSignInEnd {
    case done, stopped
    /// This one can't be caught here: the computer's own window does it.
    case atComputer
    case failed(String)
}

extension LifeStore {
    /// The sign-ins the computer can hand to this phone, nil when it can't be asked from here (`GET /computer-sign-in`).
    func readComputerSignIn() async -> ComputerSignInOffer? {
        guard whyOutOfReach == nil else { return nil }
        // Any refusal has one answer: the computer's own window does it.
        do { return try await api.readComputerSignIn() } catch { return nil }
    }

    /// One sign-in, start to end: the computer starts it, its page opens here, and where the page ends goes back to the
    /// computer. The address it ends on carries a one-time code: never logged, kept or put in an error.
    func signInOnThisPhone(_ body: [String: String], on sheet: SignInSheet) async -> PhoneSignInEnd {
        if let why = whyOutOfReach { return .failed(why) }
        let life = pairedLife
        let flow: String
        let page: SignInPage
        do {
            let start = try await api.startComputerSignIn(body)
            guard start.atComputer != true, let started = start.flow else { return .atComputer }
            guard let parsed = start.url.flatMap(SignInPage.init) else {
                dropSignIn(started)
                return .atComputer
            }
            (flow, page) = (started, parsed)
        } catch {
            return .failed(MCPError.of(error).reason)
        }
        do {
            let callback = try await sheet.callback(of: page)
            guard life?.generation == pairedLife?.generation else {
                return .failed("This \(DestinationCopy.device) is paired with another computer now. Try again.")
            }
            try await api.finishComputerSignIn(flow: flow, callback: callback)
            return .done
        } catch let end as SignInSheet.End {
            dropSignIn(flow)
            return end.words.map(PhoneSignInEnd.failed) ?? .stopped
        } catch {
            dropSignIn(flow)
            return .failed(MCPError.of(error).reason)
        }
    }

    /// The Google accounts Life uses there (`GET /google-accounts`).
    func readGoogleAccounts() async throws -> GoogleAccounts {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        return try await api.readGoogleAccounts()
    }

    /// Forgets one there, with what Life's settings kept on it (`POST /google-accounts/remove`).
    func removeGoogleAccount(_ address: String) async throws {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        try await api.removeGoogleAccount(address)
        await refreshSettings()
    }

    /// Its own task: it still goes when the sign-in's was cancelled.
    private func dropSignIn(_ flow: String) {
        Task {
            do { try await api.cancelComputerSignIn(flow: flow) } catch { _ = report(error) }
        }
    }
}
