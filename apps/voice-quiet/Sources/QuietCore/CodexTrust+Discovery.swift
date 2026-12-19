import Foundation

extension CodexTrust {
    private static let machOMagicLE: UInt32 = 0xCFFA_EDFE
    private static let machOMagicBE: UInt32 = 0xFEED_FACF
    private static let machOFatMagic: UInt32 = 0xCAFE_BABE
    private static let headerReadBytes: Int = 4096
    private static let minMachOHeaderBytes: Int = 32
    private static let cpuTypeOffset: Int = 4
    private static let fatHeaderOffset: Int = 8
    private static let fatEntryStride: Int = 20

    /// Inspects Mach-O header magic and CPU slice without executing the file.
    public static func checkMachO(at path: String, arch: Architecture = .current) -> Rejection? {
        guard let handle: FileHandle = .init(forReadingAtPath: path) else {
            return Rejection(candidate: path, code: .wrongFormat, detail: "unreadable file")
        }
        defer {
            do { try handle.close() } catch { /* Best-effort close on read handle. */  }
        }
        let headerData: Data?
        do {
            headerData = try handle.read(upToCount: Self.headerReadBytes)
        } catch {
            return Rejection(candidate: path, code: .wrongFormat, detail: "unreadable file header")
        }
        guard let data: Data = headerData, data.count >= Self.minMachOHeaderBytes else {
            return Rejection(candidate: path, code: .wrongFormat, detail: "smaller than Mach-O header")
        }
        let magic: UInt32 = data.withUnsafeBytes { buffer in
            buffer.loadUnaligned(fromByteOffset: 0, as: UInt32.self).bigEndian
        }
        if magic == Self.machOMagicLE || magic == Self.machOMagicBE {
            let rawCpu: UInt32 = data.withUnsafeBytes { buffer in
                buffer.loadUnaligned(fromByteOffset: Self.cpuTypeOffset, as: UInt32.self)
            }
            let cpu: UInt32 = magic == Self.machOMagicLE ? UInt32(littleEndian: rawCpu) : UInt32(bigEndian: rawCpu)
            return cpu == arch.cpuType
                ? nil
                : Rejection(candidate: path, code: .wrongArch, detail: "Mach-O cpu mismatch")
        }
        if magic == Self.machOFatMagic {
            return checkFatMachO(data: data, path: path, arch: arch)
        }
        return Rejection(candidate: path, code: .wrongFormat, detail: "not a Mach-O executable")
    }

    private static func checkFatMachO(data: Data, path: String, arch: Architecture) -> Rejection? {
        let sliceCount: Int = .init(
            data.withUnsafeBytes { buffer in
                buffer.loadUnaligned(fromByteOffset: Self.cpuTypeOffset, as: UInt32.self).bigEndian
            }
        )
        let limit: Int = min(sliceCount, (data.count - Self.fatHeaderOffset) / Self.fatEntryStride)
        for idx in 0..<limit {
            let offset: Int = Self.fatHeaderOffset + idx * Self.fatEntryStride
            let cpu: UInt32 = data.withUnsafeBytes { buffer in
                buffer.loadUnaligned(fromByteOffset: offset, as: UInt32.self).bigEndian
            }
            if cpu == arch.cpuType { return nil }
        }
        return Rejection(candidate: path, code: .wrongArch, detail: "universal Mach-O lacks \(arch.label)")
    }
}
