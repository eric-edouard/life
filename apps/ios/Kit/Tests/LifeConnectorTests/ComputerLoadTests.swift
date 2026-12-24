import Foundation
import LifeWire
import Testing

@Test func theComputersLoadReadsLifesAnswerAndSaysEachPartInWords() throws {
    let load = try ComputerLoad.parsed(wireText("life/read_system_resource_samples.json"))
    #expect(load.cpu == .init(level: .orange, percent: 91))
    #expect(load.disk?.freeGb == 28)
    #expect(ComputerLoad.Kind.allCases.map { $0.words(load[$0]) } == ["Working hard", "Getting full", "28 GB free"])
    #expect(ComputerLoad.Kind.memory.spoken(load.memory) == "Memory, 86% used, getting full")
}

@Test func aPartWithNoReadingIsUnknownNeverZero() throws {
    let load = try ComputerLoad.parsed(#"{"computer":{"cpu":null,"memory":null,"disk":null}}"#)
    #expect(load == ComputerLoad())
    #expect(ComputerLoad.Kind.cpu.words(load.cpu) == "Unknown")
    #expect(ComputerLoad.Kind.disk.spoken(load.disk) == "Disk, unknown")
}

@Test func askActionsAppearOnlyForOrangeOrRedMemoryAndDisk() {
    let levels: [ComputerLoad.Level?] = [nil, .unknown, .fine, .orange, .red]
    for level in levels {
        let part = level.map { ComputerLoad.Part(level: $0, percent: 90, freeGb: 20) }
        #expect(ComputerLoad.Kind.cpu.askActions(for: part).isEmpty)
        let shouldShow = level == .orange || level == .red
        let memory = ComputerLoad.Kind.memory.askActions(for: part)
        let disk = ComputerLoad.Kind.disk.askActions(for: part)
        if shouldShow {
            #expect(memory.map(\.id) == ["memory.usage", "memory.free"])
            #expect(disk.map(\.id) == ["disk.usage", "disk.free"])
            #expect(memory[0].prompt.localizedCaseInsensitiveContains("memory"))
            #expect(memory[1].prompt.localizedCaseInsensitiveContains("approval"))
            #expect(disk[0].prompt.localizedCaseInsensitiveContains("disk"))
            #expect(disk[1].prompt.localizedCaseInsensitiveContains("approval"))
        } else {
            #expect(memory.isEmpty)
            #expect(disk.isEmpty)
        }
    }
}
