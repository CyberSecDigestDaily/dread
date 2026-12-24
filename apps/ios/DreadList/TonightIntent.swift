import AppIntents

/// "What should I watch on Dread List?", for Siri, Shortcuts, Spotlight and the Action button.
struct TonightIntent: AppIntent {
    static let title: LocalizedStringResource = "What should I watch tonight?"
    static let description: IntentDescription? = IntentDescription("Your best unseen horror film on the services you pay for.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let pick = Tonight.load().first else {
            return .result(dialog: "Open the Dread List once and score a few films, then ask me again.")
        }
        var line = pick.title
        if pick.year > 0 { line += " (\(pick.year))" }
        if !pick.place.isEmpty { line += ", on \(pick.place)" }
        return .result(dialog: "\(line).")
    }
}

struct DreadShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: TonightIntent(), phrases: ["What should I watch on \(.applicationName)", "\(.applicationName) tonight"],
                    shortTitle: "Watch tonight", systemImageName: "eye")
    }
}
