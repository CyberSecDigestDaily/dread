import SwiftUI
import UIKit
import WidgetKit

/// What the widget shows, at each size.
struct TonightCard: View {
    let pick: Pick?
    let family: WidgetFamily

    static let paper = Color(red: 0.07, green: 0.067, blue: 0.047)
    private let cream = Color(red: 0.937, green: 0.902, blue: 0.722)
    private let yellow = Color(red: 0.914, green: 0.839, blue: 0.42)

    var body: some View {
        if let pick {
            switch family {
            case .accessoryInline: Text([pick.title, pick.place].filter { !$0.isEmpty }.joined(separator: ", "))
            case .accessoryRectangular: lock(pick)
            case .systemMedium: medium(pick)
            default: small(pick)
            }
        } else {
            Text("Open the Dread List to fill this in").font(.caption).foregroundStyle(cream).multilineTextAlignment(.center)
        }
    }

    private var label: some View {
        HStack(spacing: 5) {
            Circle().fill(Color(red: 1, green: 0.267, blue: 0.2)).frame(width: 7, height: 7)
            Text("TONIGHT").font(.caption2.monospaced().weight(.semibold)).foregroundStyle(cream.opacity(0.75))
        }
    }

    private func words(_ pick: Pick) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if pick.match > 0 { Text("\(pick.match)%").font(.title2.monospacedDigit().weight(.bold)).foregroundStyle(yellow) }
            Text(pick.title).font(.headline).foregroundStyle(cream).lineLimit(2).minimumScaleFactor(0.8)
            Text(pick.place).font(.caption).foregroundStyle(cream.opacity(0.7)).lineLimit(1)
        }
    }

    private func small(_ pick: Pick) -> some View {
        VStack(alignment: .leading) { label; Spacer(minLength: 4); words(pick) }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private func medium(_ pick: Pick) -> some View {
        HStack(alignment: .top, spacing: 14) {
            if let data = Tonight.posterData(pick), let image = UIImage(data: data) {
                Image(uiImage: image).resizable().aspectRatio(2 / 3, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 4))
            }
            VStack(alignment: .leading, spacing: 4) {
                label
                words(pick)
                Text(pick.pitch).font(.caption).foregroundStyle(cream.opacity(0.8)).lineLimit(2)
            }
            Spacer(minLength: 0)
        }
    }

    private func lock(_ pick: Pick) -> some View {
        VStack(alignment: .leading) {
            Text("Tonight").font(.caption2.weight(.semibold))
            Text(pick.title).font(.headline).lineLimit(1)
            Text([pick.match > 0 ? "\(pick.match)%" : "", pick.place].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
