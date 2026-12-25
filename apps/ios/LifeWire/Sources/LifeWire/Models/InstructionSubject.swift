/// The scopes his instructions hold on for one matter or chat, as Life's readers hold them (`subjectOfMatter`,
/// `memory/matters/matter-filter.ts`): its own (a new rule goes on the first), and the broader ones reaching it.
public struct InstructionSubject: Equatable, Sendable {
    public let own: [String]
    public let reaching: Set<String>

    public static func person(_ ref: String) -> Self { Self(own: [ref], reaching: []) }
}

extension Matter {
    /// Its own scope, and its project's, its people's and organizations' (a party's ref is its scope) and its sources' channels reaching it.
    public var instructionSubject: InstructionSubject {
        let people = row.parties.map(\.ref)
        let channels = sources.compactMap(\.channel).map { "channel:\($0)" }
        return InstructionSubject(
            own: ["matter:\(row.id)"],
            reaching: Set(people + channels + [row.project.map { "project:\($0.id)" }].compactMap(\.self)))
    }
}

extension ChatPageChat {
    /// One chat: its own channel, its network's and its person reaching it. A person's merged page: that person,
    /// each merged chat's channels reaching it. Nil when it is neither.
    public var instructionSubject: InstructionSubject? {
        if let ref {
            return InstructionSubject(
                own: ["channel:\(ref.key)"],
                reaching: Set(["channel:\(ref.source)"] + [personNotify?.person].compactMap(\.self)))
        }
        guard let person else { return nil }
        return InstructionSubject(
            own: [person],
            reaching: Set((merged ?? []).flatMap { ["channel:\($0.ref.key)", "channel:\($0.ref.source)"] }))
    }
}

extension PersonNow {
    public var instructionSubject: InstructionSubject { InstructionSubject(own: [row.party.ref], reaching: []) }
}
