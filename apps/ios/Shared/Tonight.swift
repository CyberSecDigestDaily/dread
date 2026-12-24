import Foundation

/// One of tonight's picks, as the page works it out from your taste and services. The app saves the top few where the
/// widget and Siri can read them, so neither needs a network connection or an account of its own.
struct Pick: Codable, Hashable, Identifiable {
    let id: String
    let title: String
    let year: Int
    /// 0 to 100, or 0 before there's enough to go on.
    let match: Int
    /// "Prime Video", "Tubi"; empty when streaming info is switched off.
    let place: String
    let pitch: String
    var poster: String?

    /// Opens the film in the app.
    var link: URL { URL(string: "dreadlist://film/\(id)")! }
}

enum Tonight {
    static let group = "group.uk.co.dreadlist"
    private static var folder: URL {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) ?? FileManager.default.temporaryDirectory
    }
    private static var file: URL { folder.appendingPathComponent("tonight.json") }

    static func load() -> [Pick] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        return (try? JSONDecoder().decode([Pick].self, from: data)) ?? []
    }

    static func save(_ picks: [Pick]) {
        guard let data = try? JSONEncoder().encode(picks) else { return }
        try? data.write(to: file, options: .atomic)
    }

    static func posterData(_ pick: Pick) -> Data? {
        guard let name = pick.poster else { return nil }
        return try? Data(contentsOf: folder.appendingPathComponent(name))
    }

    /// Keeps a poster next to the picks, and says what it's called there.
    static func keepPoster(_ data: Data, for id: String) -> String? {
        let name = "poster-\(id)"
        do { try data.write(to: folder.appendingPathComponent(name), options: .atomic) } catch { return nil }
        return name
    }

    /// Clears out posters of films that are no longer picks.
    static func tidy(keeping picks: [Pick]) {
        let keep = Set(picks.compactMap(\.poster))
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for name in names where name.hasPrefix("poster-") && !keep.contains(name) {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
    }
}
