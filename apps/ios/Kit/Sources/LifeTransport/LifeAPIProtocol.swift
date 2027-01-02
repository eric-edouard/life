import Foundation
import LifeWire

/// Raw HTTP response returned by the paired computer for an allowlisted Mac overview request.
public struct OverviewHTTPResponse: Sendable {
    public let statusCode: Int
    public let contentType: String
    public let data: Data

    public init(statusCode: Int, contentType: String, data: Data) {
        self.statusCode = statusCode
        self.contentType = contentType
        self.data = data
    }
}

/// Connector operations and their wire names, composed from cohesive domain sub-protocols.
/// Cache original JSON, decode with JSONDecoder.wire and pass ifNot on versioned reads.
public protocol LifeAPI:
    UnlockLifeAPI,
    ComputerScreenLifeAPI,
    BackupCustodyLifeAPI,
    NotificationSoundsLifeAPI,
    HeyLifeReadAPI,
    PeoplePicturesLifeAPI,
    RemindersLifeAPI,
    OwnerRequestAnswerLifeAPI,
    LifeMessagingAPI,
    LifeThreadAPI,
    LifeVaultAPI,
    LifeSettingsAPI,
    LifeFilesAPI,
    LifeActivityAPI
{}

extension LifeThreadAPI {
    /// Reads his thread with hidden entries excluded.
    public func readLifeConversation(before: String?, beforeId: Int? = nil, ifNot: String?) async throws
        -> VersionedReadResponse<ThreadRead>
    {
        try await readLifeConversation(before: before, beforeId: beforeId, ifNot: ifNot, includeHidden: false)
    }
}

extension LifeSettingsAPI {
    /// Reads his directory with hidden people excluded.
    public func readPeople(ifNot: String?) async throws -> VersionedReadResponse<PeopleList> {
        try await readPeople(ifNot: ifNot, includeHidden: false)
    }

    /// Reads active worker state with hidden items excluded.
    public func readAgentWork(ifNot: String?) async throws -> VersionedReadResponse<AgentWorkNow> {
        try await readAgentWork(ifNot: ifNot, includeHidden: false)
    }

    /// One setup step he doesn't need, or needs again: the others stay as Life holds them now, not as a screen last saw.
    public func changeSkippedSetupStep(_ id: String, isSkipped: Bool) async throws -> String {
        let skipped = try await readSkippedSetupSteps()
        return try await changeSetting(
            SettingChangeRequest(
                key: "setupSkipped", value: skipped.with(.string(id), isIn: isSkipped), confirmed: true))
    }
}

extension LifeMessagingAPI {
    /// Lists his chats with hidden chats excluded.
    public func readChatList(
        archived: Bool, before: String?, filter: String?, ifNot: String?, merged: Bool, sources: [String]?
    ) async throws -> VersionedReadResponse<ChatList> {
        try await readChatList(
            archived: archived, before: before, filter: filter, ifNot: ifNot, merged: merged, sources: sources,
            includeHidden: false)
    }

    /// Reads a chat page with hidden messages excluded.
    public func readMessagingChatPage(
        _ target: ChatPageTarget?, before: String?, after: String?, around: MessageRef?, limit: Int?
    ) async throws -> ChatPage {
        try await readMessagingChatPage(
            target, before: before, after: after, around: around, limit: limit, includeHidden: false)
    }
}
