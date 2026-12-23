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
