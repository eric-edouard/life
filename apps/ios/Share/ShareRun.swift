import Foundation
import LifeUI
import Observation
import Sharing
import SwiftUI
import UniformTypeIdentifiers

/// One share, from what iOS hands over to Life open with it.
@Observable final class ShareRun {
    enum Step: Equatable {
        case adding
        /// In `SharedInbox`, but iOS would not open Life.
        case added
        /// Items that stayed out, each with why; whether any other went in.
        case leftOut([String], isSomeAdded: Bool)
    }

    private(set) var step = Step.adding
    @ObservationIgnored private let context: NSExtensionContext?
    @ObservationIgnored private var draft: SharedInbox.Draft?
    /// A download from iCloud may take long: Cancel stops it.
    @ObservationIgnored private var loading: Progress?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var openURL: OpenURLAction?
    /// The item being added, by the name its app gives, else its file's (Files gives none).
    @ObservationIgnored private var fileName: String?

    init(context: NSExtensionContext?) { self.context = context }

    /// `openURL` is the view's: iOS takes it from a share extension, and refuses `NSExtensionContext.open`.
    func start(openURL: OpenURLAction) {
        guard task == nil else { return }
        self.openURL = openURL
        task = Task { await add() }
    }

    func tapped() {
        switch step {
        case .adding:
            task?.cancel()
            loading?.cancel()
            draft?.discard()
            context?.cancelRequest(withError: CocoaError(.userCancelled))
        case .added, .leftOut(_, isSomeAdded: false): context?.completeRequest(returningItems: nil)
        case .leftOut(_, isSomeAdded: true): Task { await openLife() }
        }
    }

    private func add() async {
        let items = (context?.inputItems ?? []).compactMap { $0 as? NSExtensionItem }
        let providers = items.flatMap { $0.attachments ?? [] }
        let draft: SharedInbox.Draft
        do { draft = try SharedInbox(folder: AppGroup.shares).begin() } catch {
            step = .leftOut([Self.notSaved(error)], isSomeAdded: false)
            return
        }
        self.draft = draft
        var words: [String] = []
        var refused: [String] = []
        for (index, provider) in providers.enumerated() {
            fileName = provider.suggestedName
            do throws(SharedInbox.Refusal) {
                switch SharedItem(types: provider.registeredTypeIdentifiers) {
                case .file(let type):
                    try await copy(provider, type: type, at: index, into: draft)
                case .link: words.append(try await string(provider, type: .url))
                case .text: words.append(try await string(provider, type: .text))
                case .folder: throw .folder
                case nil: throw .unreadable
                }
            } catch {
                refused.append(Self.line(fileName, error))
            }
            guard !Task.isCancelled else { return }
        }
        var isSomeAdded = false
        do { isSomeAdded = try draft.finish(words: words) } catch {
            draft.discard()
            refused.append(Self.notSaved(error))
        }
        if refused.isEmpty, isSomeAdded {
            await openLife()
        } else {
            step = .leftOut(refused.isEmpty ? ["There was nothing Life can take."] : refused, isSomeAdded: isSomeAdded)
        }
    }

    /// Refused, he opens Life himself: the share waits for him.
    private func openLife() async {
        guard let openURL, let link = URL(string: "life://open?screen=share") else { return }
        let isOpen = await withCheckedContinuation { done in openURL(link) { done.resume(returning: $0) } }
        if isOpen {
            context?.completeRequest(returningItems: nil)
        } else {
            step = .added
        }
    }

    /// The file lives only as long as the callback, so it is copied there.
    private func copy(
        _ provider: NSItemProvider, type: String, at index: Int, into draft: SharedInbox.Draft
    ) async throws(SharedInbox.Refusal) {
        let name = provider.suggestedName
        let (own, result): (String?, Result<Void, SharedInbox.Refusal>) = await withCheckedContinuation { done in
            loading = provider.loadFileRepresentation(forTypeIdentifier: type) { file, error in
                guard let file else {
                    return done.resume(returning: (nil, .failure(error.map(SharedInbox.Refusal.init) ?? .unreadable)))
                }
                let result = Result { () throws(SharedInbox.Refusal) in
                    try draft.add(file, at: index, named: name)
                }
                done.resume(returning: (file.lastPathComponent, result))
            }
        }
        fileName = name ?? own
        try result.get()
    }

    private func string(_ provider: NSItemProvider, type: UTType) async throws(SharedInbox.Refusal) -> String {
        let said: String? = await withCheckedContinuation { done in
            provider.loadItem(forTypeIdentifier: type.identifier) { item, _ in
                switch item {
                case let link as URL: done.resume(returning: link.absoluteString)
                case let text as String: done.resume(returning: text)
                case let data as Data: done.resume(returning: String(data: data, encoding: .utf8))
                default: done.resume(returning: nil)
                }
            }
        }
        guard let said else { throw .unreadable }
        return said
    }

    private static func notSaved(_ error: any Error) -> String {
        error.isOutOfSpace ? PhoneCopy.phoneIsFull : "Couldn’t save it on this iPhone."
    }

    private static func line(_ name: String?, _ refusal: SharedInbox.Refusal) -> String {
        let why =
            switch refusal {
            case .folder: "Life takes files, not folders."
            case .full: PhoneCopy.phoneIsFull
            case .unreadable: "It couldn’t be read."
            }
        return name.map { "\($0): \(why)" } ?? why
    }
}
