import SwiftUI
import WidgetKit

struct Night: TimelineEntry {
    let date: Date
    let pick: Pick?
}

/// Tonight's pick, then the next best on the following days, until the app is opened again and sends fresh ones.
struct Provider: TimelineProvider {
    static let sample = Pick(id: "lake-mungo-2008", title: "Lake Mungo", year: 2009, match: 91, place: "Prime Video",
                             pitch: "Australian mockumentary about a family haunted after their teenage daughter drowns.", poster: nil)

    func placeholder(in context: Context) -> Night { Night(date: .now, pick: Self.sample) }

    func getSnapshot(in context: Context, completion: @escaping (Night) -> Void) {
        completion(Night(date: .now, pick: Tonight.load().first ?? (context.isPreview ? Self.sample : nil)))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Night>) -> Void) {
        let picks = Tonight.load(), calendar = Calendar.current, today = calendar.startOfDay(for: .now)
        guard !picks.isEmpty else { completion(Timeline(entries: [Night(date: .now, pick: nil)], policy: .never)); return }
        let entries = picks.enumerated().map { day, pick in
            Night(date: day == 0 ? .now : calendar.date(byAdding: .day, value: day, to: today)!, pick: pick)
        }
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

struct TonightView: View {
    @Environment(\.widgetFamily) private var family
    let night: Night

    var body: some View {
        TonightCard(pick: night.pick, family: family)
            .widgetURL(night.pick?.link)
            .containerBackground(for: .widget) { TonightCard.paper }
    }
}

@main
struct TonightWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "tonight", provider: Provider()) { TonightView(night: $0) }
            .configurationDisplayName("Watch tonight")
            .description("Your best unseen horror film on the services you pay for.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}
