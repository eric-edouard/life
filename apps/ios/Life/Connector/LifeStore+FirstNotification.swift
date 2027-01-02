import LifeWire
import ServerAPI

extension LifeStore {
    /// Right after he allowed notifications in setup: one real one, so he sees them arrive. iOS hands over the push
    /// token and the computer hears it within seconds; without it nothing is asked, and nothing on screen waits for this.
    func showFirstNotification() async {
        for _ in 0..<10 where !PushToken.isSent(to: DeviceToken.app.paired) {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
        }
        guard PushToken.isSent(to: DeviceToken.app.paired), whyOutOfReach == nil else { return }
        // Not shown is not an error of his: Settings → Notifications says when they don't arrive.
        do { _ = try await api.sendTestNotification() } catch { _ = report(error) }
    }

    /// Submits an owner approval card for a 1-tap plugin annotation action (`POST /plugins/propose-action`).
    func proposePluginAction(_ annotation: PluginAnnotation) async throws -> PluginActionProposalResponse {
        guard let action = annotation.action else {
            throw MCPError.refused("No action attached to this annotation")
        }
        let response = try await api.proposePluginAction(
            pluginId: annotation.pluginId,
            action: action.action,
            params: action.params
        )
        _ = await refreshItemsChecked(onlyNews: true)
        return response
    }

    /// Resumes work after an expired or restart-cut runtime approval card (`POST /requests/:id/continue`).
    /// Returns nil on success, else the server or transport reason.
    func continueRuntimeApproval(id: String) async -> String? {
        do {
            try await api.continueRuntimeApproval(id: id)
            _ = await refreshItemsChecked(onlyNews: true)
            return nil
        } catch {
            return MCPError.of(error).reason
        }
    }
}
