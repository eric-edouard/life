import Foundation
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import UIKit

extension LifeStore {
    func isHostWindow(for target: PairingTarget) async -> Bool {
        do {
            return try await api.isHostWindow(for: target)
        } catch {
            return false
        }
    }

    func changeEncryption(password: String?, deleteOriginal: Int64?, for target: PairingTarget) async throws
        -> EncryptionAnswer
    {
        try await api.changeEncryption(password: password, deleteOriginal: deleteOriginal, for: target)
    }

    /// Whether this phone keeps the paired computer's password (attributes alone, no Face ID).
    var isMacPasswordKept: Bool { pairedComputer.map(vault.macPassword.isKept) ?? false }

    /// His "Run once" on an admin command card (`POST /admin/run`), to the Life its form was opened for and no other:
    /// Face ID, then the password `typed` or kept. The cards are read again whatever came of it, a lost connection
    /// included, and nothing is sent twice.
    func runAsAdmin(_ card: RequestForOwner, typed: String?, computer: String, for life: PairedLife) async throws
        -> MacPassword.Approval
    {
        guard PhoneServices.canUnlockComputer else { throw MCPError.refused(PhoneCopy.runFromPhone) }
        guard life.generation == parties.generation.current, let link = pairedComputer else { throw MCPError.notPaired }
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "admin-run") { awake.end() }
        defer { awake.end(); vault.revision += 1 }
        do {
            let approval = try await vault.macPassword.approve(
                typed: typed, link: link, reason: "Run this on \(computer)"
            ) {
                password in
                let form = AdminRun.Form(ref: card.ref, cardVersion: card.cardVersion, password: password)
                return switch try await api.runAsAdmin(form, for: life.target).outcome {
                case .accepted: .accepted
                case .refused: .refused
                case .notAsked, .unknown: .notAsked
                }
            }
            if approval == .sent(.refused) { unlock.adminRefused() }
            if approval != .notSent { await refreshItems() }
            return approval
        } catch {
            await refreshItems()
            throw error
        }
    }
}
