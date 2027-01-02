import Foundation
import LifeWire

/// Main Life thread, asks, matters, calendar appointments, phone search, saved lines and plugin proposals.
public protocol LifeThreadAPI: Sendable {
    /// The card a push names, from `target` (nil: the Life paired now).
    func readPendingOwnerRequests(pushId: String, for target: PairingTarget) async throws -> String
    /// A page of his thread, newest 3 days first (`before` / `beforeId`: the page `earlier` / `nextEntries` named);
    /// `ifNot` the version held.
    func readLifeConversation(before: String?, beforeId: Int?, ifNot: String?, includeHidden: Bool) async throws
        -> VersionedReadResponse<ThreadRead>
    /// One exact thread exchange addressed by its opaque notification `pushId` (for notification previews & deep links).
    func readLifeConversation(pushId: String, for target: PairingTarget, timeout: TimeInterval?) async throws
        -> ThreadRead
    /// What a `life:` link names, opened by its ref from `target` (nil: the Life paired now).
    func fetch(_ ref: String, for target: PairingTarget) async throws -> String
    /// A matter in full (`read_matter`), as `Matter`: its page, from `target` (nil: the Life paired now).
    func readMatter(_ id: String, for target: PairingTarget) async throws -> String
    /// One project with its matters (`read_matters` of it).
    func readProject(_ id: String, for target: PairingTarget) async throws -> String
    /// Structured tiered search for the owner's phone (`search_phone`: `fast` Life turns, `deep` pendant transcripts).
    func searchPhone(query: String, tier: PhoneSearchReply.Tier, limit: Int?) async throws -> PhoneSearchReply
    /// His Remove of one saved line (`delete_from_memory` on its `msg:told-life|…`): with no `confirm`, or one of a set
    /// that has changed, what would go; with it, removed.
    func removeSavedLine(_ ref: String, said: String, confirm: String?) async throws -> SavedLineAnswer
    /// The next event of the calendar Life is given (`read_next_calendar_event`), for the Home Screen widget.
    func readNextCalendarEvent() async throws -> NextCalendarEvent
    /// His Remove (`isOn` false) or Undo (`isOn` true) of one, from `target`.
    func removeOrRestoreLifeAppointment(_ id: String, isOn: Bool, for target: PairingTarget) async throws -> String
    /// One appointment Life holds on `target`, by appointment id or push id (`read_life_calendar_appointment`).
    func readAppointment(_ key: AppointmentKey, for target: PairingTarget, timeout: TimeInterval?) async throws
        -> String
    /// Set the next actor on `target` to the owner when `isHis`, otherwise Life (`correct_memory`, `matter-holder`).
    func holdMatter(_ id: String, isHis: Bool, for target: PairingTarget) async throws -> String
    /// Mark the matter done or dropped on `target`, ending all open steps (`correct_memory`, `outdated`).
    func closeMatter(_ id: String, isDropped: Bool, for target: PairingTarget) async throws -> String
    /// `ask_life` streams progress until the answer, and also handles Stop, reactions and presence.
    func askLife(
        _ request: MainSessionRequest, answerKey: String?, onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String
    /// His words for Life to remember (`save_owner_words_to_memory`), exactly as he confirmed them.
    func saveOwnerWordsToMemory(_ said: String) async throws -> String
    /// One to-do added to his list (`change_todo_item`): its JSON answer, `line` (what changed) and `result`.
    func addTodoItem(_ item: TodoItemAdded) async throws -> String
    /// Turns a 1-tap plugin annotation action into an owner approval card (`POST /plugins/propose-action`).
    func proposePluginAction(
        pluginId: String, action: String, params: [String: PluginAnnotation.Action.ParamValue]?
    ) async throws -> PluginActionProposalResponse
    /// Resumes work after an expired or restart-cut runtime approval card (`POST /requests/:id/continue`).
    func continueRuntimeApproval(id: String) async throws
}
