import LifeTransport
import LifeWire

extension FakeLife {
    internal func streamBrowserTurn(
        ref _: String, cardVersion _: String, viewport _: BrowserTurn.Viewport?, for _: PairingTarget,
        hear _: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) throws {
        throw MCPError.needsUpdate("This Life doesn’t stream a page.")
    }

    internal func readProject(_: String, for _: PairingTarget) throws -> String {
        throw MCPError.unreachable
    }

    internal func searchPhone(query _: String, tier: PhoneSearchReply.Tier, limit _: Int?) -> PhoneSearchReply {
        PhoneSearchReply(tier: tier, hits: [])
    }

    internal func searchChatMessages(q _: String, limit _: Int?) -> ChatMessageSearchReply {
        ChatMessageSearchReply()
    }

    internal func proposePluginAction(
        pluginId _: String, action _: String, params _: [String: PluginAnnotation.Action.ParamValue]?
    ) throws -> PluginActionProposalResponse {
        throw MCPError.refused("Plugin actions are unavailable")
    }

    internal func continueRuntimeApproval(id _: String) throws {
        throw MCPError.refused("Continue task is unavailable")
    }
}
