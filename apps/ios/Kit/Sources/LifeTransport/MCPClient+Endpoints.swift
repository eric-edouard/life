import Foundation
import LifeWire
import MacLink
import Synchronization
import Wire

extension MCPClient {
    /// Keeps the photo or file at `file` on Life's Mac (`POST /files`, its raw bytes), bound to `target`: Life's id for
    /// it. `sent` hears the bytes gone so far, from the beginning again after a 401. For `chat`, Life says first what that
    /// chat can't take: named in a header, never in the URL.
    func uploadFile(
        _ file: URL, type: String, chat: ChatRef?, for target: PairingTarget,
        sent: @escaping @Sendable (Int64) -> Void
    ) async throws -> String {
        let data = try await files(
            method: "POST", path: "files", type: type, timeout: Self.fileIdleSeconds,
            of: try await session.pairing(for: target),
            words: Self.refusal,
            exchange: { [http] in
                var request = $0
                let ref = chat?.description.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)
                request.setValue(ref, forHTTPHeaderField: "x-life-chat")
                return try await http.upload(file, as: request, sent: sent)
            })
        struct Kept: Decodable { let id: String }
        guard let kept = try? JSONDecoder.json().decode(Kept.self, from: data) else {
            throw MCPError.failed("Life’s answer holds no file.")
        }
        return kept.id
    }

    /// A thread attachment’s bytes (`GET /files/<id>`), bound to `target`, as a file of its caller's to move or delete.
    func readFile(_ id: String, for target: PairingTarget) async throws -> URL {
        try await download("files/\(id)", for: target)
    }

    /// A notification sound's audio (`GET /notification-sounds/<id>`): a file of its caller's to move or delete.
    func readNotificationSound(_ id: String, for target: PairingTarget) async throws -> URL {
        try await download("notification-sounds/\(id)", for: target)
    }

    /// The `index`th file of card `card`'s draft (`GET /files/<card>/<index>`), while the card is his; with `thumb`, a
    /// picture of it for a tile (`?form=thumb`): a file of its caller's to move or delete.
    func readCardFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL {
        try await download(
            "files/\(card)/\(index)", query: thumb ? [URLQueryItem(name: "form", value: "thumb")] : [], for: target)
    }

    /// The `index`th review/proof file of card `card` (`GET /files/<card>/review/<index>`), verified against its stamped sha256.
    func readReviewFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL {
        try await download(
            "files/\(card)/review/\(index)",
            query: thumb ? [URLQueryItem(name: "form", value: "thumb")] : [], for: target)
    }

    private func download(
        _ path: String, query: [URLQueryItem] = [], for target: PairingTarget
    ) async throws -> URL {
        try await files(
            method: "GET", path: path, query: query, type: nil, timeout: Self.fileIdleSeconds,
            of: try await session.pairing(for: target),
            words: { _ in "" },
            exchange: { [http] request, reportConnectionLost in
                let (file, answer) = try await http.download(
                    for: request, reportConnectionLost: reportConnectionLost)
                // A refusal's body is no file of his.
                if !(200..<300).contains(answer.statusCode) { try? FileManager.default.removeItem(at: file) }
                return (file, answer)
            })
    }

    /// A chat file's bytes in one form (`GET /chat-files/<token>?form=`), at 60 s: a first `playable` may transcode
    /// for longer than a read's 10 s, and a slow file is not a sleeping Mac.
    /// One read per file and form at a time, its bytes then kept in `fileCache`.
    func readChatFile(_ token: String, form: ChatFileForm) async throws -> Data {
        let key = "\(token) \(form.rawValue)"
        let read = chatFileReads.state.withLock { state in
            if let read = state.running[key] { return read }
            let read = Task {
                try await files(
                    method: "GET", path: "chat-files/\(token)",
                    query: [URLQueryItem(name: "form", value: form.rawValue)], body: nil, type: nil, timeout: 60)
            }
            state.running[key] = read
            return read
        }
        defer { chatFileReads.state.withLock { if $0.running[key] == read { $0.running[key] = nil } } }
        let data = try await read.value
        try Task.checkCancellation()  // its asker left (a page closed): its bytes stay cached, never handed on
        return data
    }

    /// Forgets every chat file kept and under way (a hide, a deletion, a new pairing): a read already going stores
    /// nothing, and no later ask joins it.
    public func clearChatFileCache() {
        chatFileReads.state.withLock { state in
            state.epoch &+= 1
            for read in state.running.values { read.cancel() }
            state.running = [:]
            fileCache.removeAllCachedResponses()
        }
    }

    /// One `POST /web-address/proof` (`WebAddressProof`): this install's proof, or nil to ask what to prove.
    func webAddressProof(_ proof: WebAddressProof.Proof?, for target: PairingTarget)
        async throws -> WebAddressProof.Answer
    {
        // An empty body, never nil: the Mac may first ask the relay and Let's Encrypt, past a read's 10 seconds.
        let body = try proof.map { try JSONEncoder().encode($0) } ?? Data()
        let data = try await files(
            method: "POST", path: "web-address/proof", body: body, type: "application/json", for: target)
        return WebAddressProof.Answer(data)
    }

    /// One step of his card's sign-in form (`POST /sign-in`, `POST /sign-in/code`, `POST /sign-in/1password`), at 120 s:
    /// the Mac starts a clean browser and waits on the site. A refusal comes back in Life's own words.
    func signIn(_ body: some Encodable, path: String, for target: PairingTarget) async throws -> SiteSignIn.Answer {
        let data = try await files(
            method: "POST", path: path, body: try JSONEncoder().encode(body), type: "application/json", timeout: 120,
            for: target)
        return try JSONDecoder.json().decode(SiteSignIn.Answer.self, from: data)
    }

    /// One poll or action on an active browser turn (`POST /browser-turn`), at 120 s.
    func browserTurn(_ body: BrowserTurn.LookRequest, for target: PairingTarget) async throws -> BrowserTurn.Answer {
        let data = try await files(
            method: "POST", path: "browser-turn", body: try JSONEncoder().encode(body), type: "application/json",
            timeout: 120, for: target)
        return try JSONDecoder.json().decode(BrowserTurn.Answer.self, from: data)
    }

    /// His "Run once" (`POST /admin/run`): macOS checks the password, then the computer answers at once. A refusal comes
    /// back in Life's own words.
    func isHostWindow(for target: PairingTarget) async throws -> Bool {
        let data = try await files(
            method: "GET", path: "storage/encryption", body: nil, type: nil, for: target)
        return try JSONDecoder().decode(Bool.self, from: data)
    }

    func changeEncryption(password: String?, deleteOriginal: Int64?, for target: PairingTarget) async throws
        -> EncryptionAnswer
    {
        struct Tap: Encodable { let password: String?; let deleteOriginal: Int64? }
        let data = try await files(
            method: "POST", path: "storage/encryption",
            body: JSONEncoder().encode(Tap(password: password, deleteOriginal: deleteOriginal)),
            type: "application/json", timeout: 125, for: target)
        return try JSONDecoder.json().decode(EncryptionAnswer.self, from: data)
    }

    func runAsAdmin(_ form: AdminRun.Form, for target: PairingTarget) async throws -> AdminRun.Answer {
        let data = try await files(
            method: "POST", path: "admin/run", body: try JSONEncoder().encode(form), type: "application/json",
            timeout: 120, for: target)
        return try JSONDecoder.json().decode(AdminRun.Answer.self, from: data)
    }

    /// Saved logins matching an open sign-in card (`POST /sign-in/matches`). Never cached on disk.
    func signInMatches(_ body: SiteSignIn.MatchesRequest, for target: PairingTarget)
        async throws -> SiteSignIn.MatchesAnswer
    {
        let data = try await files(
            method: "POST", path: "sign-in/matches", body: try JSONEncoder().encode(body), type: "application/json",
            timeout: 30, for: target)
        return try JSONDecoder.json().decode(SiteSignIn.MatchesAnswer.self, from: data)
    }

    func readVaultItems(for target: PairingTarget) async throws -> CodeSaves? {
        let data = try await files(
            method: "GET", path: "vault/items", body: nil, type: nil, timeout: 15, for: target)
        guard data.count <= 8 * 1024 * 1024 else { throw MCPError.failed("Encrypted copies are too large.") }
        return try JSONDecoder().decode(CodeSaves?.self, from: data)
    }

    func replaceVaultItems(_ replace: CodeSaves.Replace, for target: PairingTarget) async throws {
        struct Reply: Decodable { let ok: Bool }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let body = try encoder.encode(replace)
        guard body.count <= 2 * 8 * 1024 * 1024 + 4096 else {
            throw MCPError.failed("Encrypted copies are too large.")
        }
        let data = try await files(
            method: "POST", path: "vault/items/replace", body: body,
            type: "application/json", timeout: 30, for: target)
        guard try JSONDecoder().decode(Reply.self, from: data).ok else {
            throw MCPError.failed("Couldn’t confirm the change.")
        }
    }

    func readCodeSaves(for target: PairingTarget) async throws -> CodeSaves? {
        let data = try await files(
            method: "GET", path: "code-saves", body: nil, type: nil, timeout: 15, for: target)
        guard data.count <= 8 * 1024 * 1024 else { throw MCPError.failed("Encrypted saves are too large.") }
        return try JSONDecoder().decode(CodeSaves?.self, from: data)
    }

    func changeCodeSaves(_ change: CodeSaves.Change, for target: PairingTarget) async throws {
        _ = try await files(
            method: "POST", path: "code-saves", body: try JSONEncoder().encode(change),
            type: "application/json", timeout: 15, for: target)
    }

    /// Settings → Privacy → Saved logins 1Password status (`GET /vault/1password`). Never in `read_settings`.
    func readOnePasswordStatus() async throws -> VaultOnePassword.Status {
        let data = try await files(method: "GET", path: "vault/1password", body: nil, type: nil, timeout: 15)
        return try JSONDecoder.json().decode(VaultOnePassword.Status.self, from: data)
    }

    /// Connects a 1Password service account token (`POST /vault/1password/connect`).
    func connectOnePassword(_ body: VaultOnePassword.Connect) async throws -> VaultOnePassword.Status {
        let data = try await files(
            method: "POST", path: "vault/1password/connect", body: try JSONEncoder().encode(body),
            type: "application/json", timeout: 30)
        return try JSONDecoder.json().decode(VaultOnePassword.Status.self, from: data)
    }

    /// "Sign in without asking" (`POST /vault/1password/auto-sign-in`).
    func setOnePasswordAutoSignIn(_ body: VaultOnePassword.AutoSignIn) async throws -> VaultOnePassword.Status {
        let data = try await files(
            method: "POST", path: "vault/1password/auto-sign-in", body: try JSONEncoder().encode(body),
            type: "application/json", timeout: 15)
        return try JSONDecoder.json().decode(VaultOnePassword.Status.self, from: data)
    }

    /// Disconnects 1Password (`POST /vault/1password/disconnect`).
    func disconnectOnePassword() async throws -> VaultOnePassword.Status {
        let data = try await files(
            method: "POST", path: "vault/1password/disconnect", body: Data(), type: "application/json", timeout: 15)
        return try JSONDecoder.json().decode(VaultOnePassword.Status.self, from: data)
    }

    /// Explicitly opted-in retained browser sessions on his computer (`GET /sign-in/sessions`).
    func readRetainedSessions() async throws -> [SiteSignIn.RetainedSession] {
        let data = try await files(method: "GET", path: "sign-in/sessions", body: nil, type: nil, timeout: 15)
        return try JSONDecoder.json().decode(SiteSignIn.RetainedSessionsAnswer.self, from: data).sessions
    }

    /// Signs out and deletes a retained browser session (`POST /sign-in/sessions/revoke`).
    func revokeRetainedSession(id: String) async throws -> SiteSignIn.RevokeSessionOutcome {
        let body = try JSONEncoder().encode(SiteSignIn.RevokeSessionRequest(id: id))
        let data = try await files(
            method: "POST", path: "sign-in/sessions/revoke", body: body, type: "application/json", timeout: 30)
        return try JSONDecoder.json().decode(SiteSignIn.RevokeSessionAnswer.self, from: data).outcome
    }

    /// Backup from the phone (`GET /backup`, `backup-routes.ts`): his phone's app only.
    func readHostBackup() async throws -> HostBackup {
        try JSONDecoder.json().decode(
            HostBackup.self, from: try await files(method: "GET", path: "backup", body: nil, type: nil))
    }

    func startHostBackup(_ folder: String) async throws -> String {
        struct Started: Decodable { let key: String }
        return try await post("backup/start", ["folder": folder], as: Started.self).key
    }

    func saidBackupKeyKept(keyId: String) async throws {
        guard BackupKeys.isValidID(keyId) else {
            throw MCPError.failed("Backup key confirmation failed. Confirm the key on your computer.")
        }
        struct Kept: Decodable { let isKeyUnsaved: Bool }
        let kept = try await post("backup/key-saved", ["keyId": keyId], as: Kept.self)
        if kept.isKeyUnsaved {
            throw MCPError.failed("Your computer still needs you to confirm the backup key.")
        }
    }

    func askForRecoveryKey() async throws -> String? {
        struct Told: Decodable { let key: String? }
        return try await post("recovery-key", [:], as: Told.self).key
    }

    /// The computer's sign-ins finished on this phone (`computer-sign-in-routes.ts`): his phone's app only.
    func readComputerSignIn() async throws -> ComputerSignInOffer {
        try JSONDecoder.json().decode(
            ComputerSignInOffer.self,
            from: try await files(method: "GET", path: "computer-sign-in", body: nil, type: nil, timeout: 30))
    }

    func startComputerSignIn(_ body: [String: String]) async throws -> ComputerSignInStart {
        try await post("computer-sign-in/start", body, as: ComputerSignInStart.self, timeout: 90)
    }

    /// The computer finishes the sign-in before it answers, which can take a while.
    func finishComputerSignIn(flow: String, callback: String) async throws {
        _ = try await post(
            "computer-sign-in/finish", ["callback": callback, "flow": flow], as: Done.self, timeout: 180)
    }

    func cancelComputerSignIn(flow: String) async throws {
        _ = try await post("computer-sign-in/cancel", ["flow": flow], as: Done.self)
    }

    /// His Google accounts there (`google-accounts-routes.ts`): the computer may ask Google whether each still works.
    func readGoogleAccounts() async throws -> GoogleAccounts {
        try JSONDecoder.json().decode(
            GoogleAccounts.self,
            from: try await files(method: "GET", path: "google-accounts", body: nil, type: nil, timeout: 60))
    }

    func removeGoogleAccount(_ address: String) async throws {
        _ = try await post("google-accounts/remove", ["address": address], as: Done.self, timeout: 60)
    }

    /// The code that pairs a new phone (`new-phone-routes.ts`), for this phone to draw and never keep.
    func makeNewPhoneCode() async throws -> NewPhoneCode {
        try NewPhoneCode.parsed(
            try await files(method: "POST", path: "phone/new-phone-code", body: nil, type: nil, timeout: 30))
    }

    private struct Done: Decodable { let done: Bool }

    func sendTestNotification() async throws -> Bool {
        struct Sent: Decodable { let sent: Bool }
        return try await post("notifications-test", [:], as: Sent.self).sent
    }

    func proposePluginAction(
        pluginId: String, action: String, params: [String: PluginAnnotation.Action.ParamValue]?
    ) async throws -> PluginActionProposalResponse {
        struct Body: Encodable {
            let pluginId: String
            let action: String
            let params: [String: PluginAnnotation.Action.ParamValue]?
        }
        let data = try await files(
            method: "POST", path: "plugins/propose-action",
            body: try JSONEncoder().encode(Body(pluginId: pluginId, action: action, params: params)),
            type: "application/json", timeout: 25)
        return try JSONDecoder.json().decode(PluginActionProposalResponse.self, from: data)
    }

    private func post<Answer: Decodable>(
        _ path: String, _ body: [String: String], as _: Answer.Type, timeout: TimeInterval = 30
    ) async throws -> Answer {
        let data = try await files(
            method: "POST", path: path, body: try JSONEncoder().encode(body), type: "application/json",
            timeout: timeout)
        return try JSONDecoder.json().decode(Answer.self, from: data)
    }

    /// One onboarding or pendant pairing step for Life's developer (`POST /reporting/phone`).
    func reportToDeveloper(_ report: PhoneReport.Submission) async throws {
        _ = try await files(
            method: "POST", path: "reporting/phone", body: try JSONEncoder().encode(report), type: "application/json",
            timeout: 10)
    }

    struct StaleActivityKey: Decodable, Error { let generation: Int64 }

    /// Pin the exact grant for bearer refresh. Direct requests reserve a new counter on each attempt, including 401.
    private func registerActivity(_ method: String, pairing: LifeEndpoint, body: Data) async throws {
        if pairing.macLink != nil {
            try await sendActivityRequest(method, pairing: pairing, body: body)
            return
        }
        try await session.registerActivity {
            try await self.sendActivityRequest(method, pairing: pairing, body: body)
        }
    }

    private func sendActivityRequest(_ method: String, pairing: LifeEndpoint, body: Data) async throws {
        _ = try await files(
            method: method, path: "live-activity-token", type: "application/json", timeout: Self.readTimeoutSeconds,
            of: pairing, words: Self.refusal
        ) { request in
            var request = request
            if pairing.macLink != nil {
                request.httpBody = body
                return try await http.data(for: request, followingRedirects: false)
            }
            let exchange = try enrollment.request(for: pairing, method: method)
            let message = try exchange.seal(body)
            request.httpBody = try JSONEncoder().encode(message)
            let (data, reply) = try await http.data(for: request, followingRedirects: false)
            if reply.statusCode == 401 { return (Data(), reply) }
            let verified = try exchange.open(data, status: reply.statusCode, request: message.box)
            if method == "POST", reply.statusCode == 200 || reply.statusCode == 410 {
                guard try await session.pairing() == pairing else { throw MCPError.notPaired }
                try enrollment.finish(exchange, expired: reply.statusCode == 410)
            }
            return (verified, reply)
        }
    }

    func readActivityOffer() async throws -> ActivityOffer? {
        struct Eligibility: Decodable { let confirmationRequired: Bool }
        let pairing = try await session.pairing()
        guard pairing.macLink == nil, pairing.origin.scheme == "https",
            enrollment.read(pairing.activityOwner) == nil
        else { return nil }
        let data = try await files(
            method: "GET", path: "live-activity-token", type: nil, timeout: Self.readTimeoutSeconds,
            of: pairing, words: Self.refusal
        ) { request in try await http.data(for: request, followingRedirects: false) }
        guard try JSONDecoder().decode(Eligibility.self, from: data).confirmationRequired,
            try await session.pairing() == pairing, enrollment.read(pairing.activityOwner) == nil
        else { return nil }
        return ActivityOffer(endpoint: pairing)
    }

    /// A pending confirmation survives a lost reply. Resume before eligibility reads, even after the host accepted it.
    func confirmActivity(_ code: ActivityConfirmation?) async throws {
        let pairing = try await session.pairing()
        guard pairing.macLink == nil, pairing.origin.scheme == "https" else {
            if code != nil { throw MCPError.notPaired }
            return
        }
        if code == nil, enrollment.read(pairing.pendingActivityOwner) == nil { return }
        try await session.registerActivity {
            guard try await session.pairing() == pairing, code == nil || code?.endpoint == pairing else {
                throw MCPError.notPaired
            }
            if enrollment.read(pairing.activityOwner) != nil { return }
            if let code { try enrollment.stage(code) }
            try await sendActivityRequest("POST", pairing: pairing, body: Data(#"{"confirm":true}"#.utf8))
            guard enrollment.read(pairing.activityOwner) != nil else { throw MCPError.unreachable }
        }
    }

    internal func setLiveActivityToken(_ hex: String, askId: UUID?) async throws {
        struct Body: Encodable {
            let askId: UUID?
            let token: String
            let generation: Int64
            let activityKey: Data
        }
        let pairing = try await session.pairing()
        let owner = pairing.activityOwner
        guard pairing.macLink != nil || enrollment.read(owner) != nil else { throw MCPError.notPaired }
        let target = PairingTarget(origin: pairing.origin, clientID: pairing.clientID)
        let binding = try activityRegistration(owner, true, nil, 0)
        guard let key = binding.key else { throw MCPError.notPaired }
        let body = Body(askId: askId, token: hex, generation: binding.generation, activityKey: key)
        do {
            try await registerActivity("PUT", pairing: pairing, body: JSONEncoder().encode(body))
        } catch let stale as StaleActivityKey {
            guard stale.generation >= binding.generation, try await session.pairing(for: target) == pairing else {
                throw MCPError.notPaired
            }
            _ = try activityRegistration(owner, true, binding.generation, stale.generation)
            throw ActivityKeyRenewed()
        }
    }

    /// Erase local authority before a potentially offline DELETE. Older clears cannot retire a renewed registration.
    internal func clearLiveActivityTokens() async throws {
        let pairing = try await session.pairing()
        let binding = try activityRegistration(pairing.activityOwner, false, nil, 0)
        try await registerActivity(
            "DELETE", pairing: pairing, body: JSONEncoder().encode(["generation": binding.generation]))
    }

}

extension MCPClient {
    /// One paired exchange. Neither a redirect nor a rejected bearer may repeat a decision.
    func hostUpdate(for target: PairingTarget, decision: HostUpdate.Decision?) async throws -> HostUpdate.Response {
        let pairing = try await session.pairing(for: target)
        let bearer = try await session.bearer(of: pairing)
        var request = URLRequest(url: pairing.origin.appending(path: "host-update"))
        request.macLink = pairing.macLink
        request.timeoutInterval = Self.readTimeoutSeconds
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        if let decision {
            request.httpMethod = "POST"
            request.httpBody = try JSONEncoder().encode(decision)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        try Task.checkCancellation()
        let (data, response) =
            decision == nil
            ? try await http.dataRetryingDropOnce(for: request, followingRedirects: false)
            : try await http.data(for: request, followingRedirects: false)
        let phone = PhoneVersionFit(
            range: response.value(forHTTPHeaderField: "Life-Protocol"),
            pilot: response.value(forHTTPHeaderField: "Life-Pilot-Build"),
            installed: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
        let hostMovingSince = response.value(forHTTPHeaderField: "Life-Host-Moving")
        switch response.statusCode {
        case 200 where decision == nil && data.count <= 32768:
            let status: HostUpdate
            do {
                status = try JSONDecoder().decode(HostUpdate.self, from: data)
            } catch {
                if phone.isKnown { return .inactive(phone, hostMovingSince: hostMovingSince) }
                throw URLError(.cannotParseResponse)
            }
            let version = /[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/
            guard status.current.wholeMatch(of: version) != nil,
                status.target.map({ $0.wholeMatch(of: version) != nil }) ?? true,
                (status.notes?.count ?? 0) <= 2000
            else { throw URLError(.cannotParseResponse) }
            return .status(status, phone, hostMovingSince: hostMovingSince)
        case 204 where decision == nil: return .inactive(phone, hostMovingSince: hostMovingSince)
        case 202 where decision != nil: return .received
        case 409 where decision != nil: return .stale
        case 403, 404: return .unavailable
        default: throw URLError(.badServerResponse)
        }
    }

    /// Fetches a private artifact manifest and wrapper HTML over the authenticated paired channel and independently
    /// verifies the SHA-256 wrapper digest and manifest digest header before returning bytes.
    func readArtifactPreview(_ ref: ArtifactRef, for target: PairingTarget) async throws -> ArtifactPreviewPayload {
        let pairing = try await session.pairing(for: target)
        let bearer = try await session.bearer(of: pairing)

        func get(_ path: String, maxBytes: Int) async throws -> (Data, HTTPURLResponse) {
            var request = URLRequest(url: pairing.origin.appending(path: path))
            request.macLink = pairing.macLink
            request.timeoutInterval = 30
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
            try Task.checkCancellation()
            let (data, response) = try await http.dataRetryingDropOnce(for: request, followingRedirects: false)
            guard response.statusCode == 200, data.count <= maxBytes else {
                throw URLError(.badServerResponse)
            }
            return (data, response)
        }

        let basePath = "artifacts/\(ref.artifactId)/revisions/\(ref.revisionId)"
        let (manifestData, _) = try await get("\(basePath)/manifest", maxBytes: 65_536)
        let envelope = try JSONDecoder.json().decode(ArtifactPreviewManifestEnvelope.self, from: manifestData)
        let manifest = envelope.manifest
        guard manifest.artifactId == ref.artifactId, manifest.revisionId == ref.revisionId else {
            throw URLError(.cannotParseResponse)
        }

        let (previewData, previewResponse) = try await get("\(basePath)/preview", maxBytes: 2 * 1024 * 1024)
        let computedWrapperDigest = sha256Hex(previewData)
        let headerDigest = previewResponse.value(forHTTPHeaderField: "X-Life-Artifact-Digest")
        let contentType = previewResponse.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
        guard contentType.hasPrefix("application/octet-stream"),
            computedWrapperDigest == manifest.wrapperDigest,
            headerDigest == manifest.digest,
            let html = String(data: previewData, encoding: .utf8)
        else {
            throw URLError(.cannotParseResponse)
        }
        return ArtifactPreviewPayload(manifest: manifest, wrapperHTML: html, verifiedDigest: manifest.digest)
    }
    /// Passes one allowlisted overview request to the paired computer with the pairing's bearer token,
    /// refreshing once on 401 and retrying a dropped GET once. Returns real status codes and bodies
    /// (including 400/401/403/404/503) so the overview page draws Life's own words and notices.
    func overviewRequest(
        method: String, path: String, query: [URLQueryItem], body: Data?, contentType: String?,
        timeout: TimeInterval, for target: PairingTarget
    ) async throws -> OverviewHTTPResponse {
        let pairing = try await session.pairing(for: target)
        if path == "storage/encryption", pairing.macLink == nil { throw MCPError.failed(Self.macLinkRequiredReason) }
        let canRetryDrop = method == "GET"
        var bearer = try await session.bearer(of: pairing)
        var retriedDrop = false
        var refreshedBearer = false
        let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
        while true {
            let base = pairing.origin.appending(path: trimmed)
            var request = URLRequest(url: query.isEmpty ? base : base.appending(queryItems: query))
            request.macLink = pairing.macLink
            request.httpMethod = method
            request.httpBody = body
            request.timeoutInterval = timeout
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
            if let contentType {
                request.setValue(contentType, forHTTPHeaderField: "Content-Type")
            }
            try Task.checkCancellation()
            let (data, answer): (Data, HTTPURLResponse)
            do {
                (data, answer) = try await http.data(
                    for: request, followingRedirects: false, reportConnectionLost: canRetryDrop && !retriedDrop)
            } catch is LifeHTTP.ConnectionLost where canRetryDrop && !retriedDrop {
                retriedDrop = true
                continue
            }
            if answer.statusCode == 401 {
                guard !refreshedBearer else { throw MCPError.unknownPhone }
                refreshedBearer = true
                bearer = try await session.refreshed(rejecting: bearer, of: pairing)
                continue
            }
            return OverviewHTTPResponse(
                statusCode: answer.statusCode,
                contentType: answer.value(forHTTPHeaderField: "Content-Type") ?? "application/json",
                data: data)
        }
    }
}

extension MCPLifeAPI {
    public func overviewRequest(
        method: String, path: String, query: [URLQueryItem], body: Data?, contentType: String?,
        timeout: TimeInterval, for target: PairingTarget
    ) async throws -> OverviewHTTPResponse {
        try await client.overviewRequest(
            method: method, path: path, query: query, body: body, contentType: contentType,
            timeout: timeout, for: target)
    }
}

/// Re-register the current system tokens once under the replacement key.
