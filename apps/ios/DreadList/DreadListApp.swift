import SwiftUI

@main @MainActor
struct DreadListApp: App {
    @StateObject private var web = WebModel()

    var body: some Scene {
        WindowGroup {
            RootView(web: web)
                .onOpenURL { web.open($0) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL { web.open(url) }
                }
        }
    }
}

struct RootView: View {
    @ObservedObject var web: WebModel

    var body: some View {
        ZStack {
            Color("Background").ignoresSafeArea()
            // The page lays itself out around the notch and home bar.
            WebView(web: web).ignoresSafeArea()
            if web.failed { OfflineView { web.reload() } }
        }
        .preferredColorScheme(web.scheme)
    }
}

/// Only for a first launch with no signal: after that the page's own offline copy opens.
struct OfflineView: View {
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image("Mark").resizable().frame(width: 72, height: 72)
            Text("No signal").font(.title2.weight(.semibold))
            Text("The Dread List needs a connection the first time it opens.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            Button("Try again", action: retry).buttonStyle(.borderedProminent).tint(Color("Accent")).foregroundStyle(Color("Background"))
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color("Background"))
    }
}
