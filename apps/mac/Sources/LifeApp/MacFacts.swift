import Foundation

/// What this Mac is, read once for the first step: the machine's own words, and whether it can hear his voice itself (an
/// Apple chip, macOS 14, 16 GB of memory).
struct MacFacts {
  /// "MacBook Air · M2 · 16 GB · 212 GB free"
  let line: String
  let capable: Bool

  /// The machine (`system_profiler`), the macOS version and the home's free space: once, for the whole window.
  static func read() async -> MacFacts {
    struct Hardware: Decodable {
      struct Machine: Decodable {
        let chip_type: String?
        let machine_name: String?
        let physical_memory: String?
      }
      let SPHardwareDataType: [Machine]
    }
    let answered = await Helper.run(
      executable: URL(filePath: "/usr/sbin/system_profiler"), ["SPHardwareDataType", "-json"],
      environment: Helper.toolEnvironment)
    let machine = (try? JSONDecoder().decode(Hardware.self, from: Data(answered.out.utf8)))?.SPHardwareDataType.first
    let chip = machine?.chip_type ?? ""
    // "Apple M2" is the chip he calls M2.
    let named = chip.replacingOccurrences(of: "Apple ", with: "")
    let memory = machine?.physical_memory ?? ""
    let free = freeSpace(of: FileManager.default.homeDirectoryForCurrentUser)
    let line = [machine?.machine_name, named, memory, free].compactMap { $0 }.filter { !$0.isEmpty }
      .joined(separator: " · ")
    let gigabytes = Double(memory.prefix { $0.isNumber }) ?? 0
    return MacFacts(
      line: line + " free",
      capable: chip.hasPrefix("Apple") && ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 14
        && gigabytes >= 16)
  }

  /// What a folder's volume has free, as the Finder would write it: "212 GB", "1.8 TB".
  static func freeSpace(of url: URL) -> String {
    let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    let formatter = ByteCountFormatter()
    formatter.countStyle = .file
    formatter.allowedUnits = [.useGB, .useTB]
    return formatter.string(fromByteCount: values?.volumeAvailableCapacityForImportantUsage ?? 0)
  }
}
