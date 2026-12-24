import SwiftUI
import WebKit
import WidgetKit
import XCTest
@testable import DreadList

/// The seams between the app and the page. They load the live site, so they need a network connection.
@MainActor
final class DreadListTests: XCTestCase {
    private func wait(_ what: String, seconds: Double = 40, for test: () async -> Bool) async throws {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if await test() { return }
            try await Task.sleep(nanoseconds: 300_000_000)
        }
        XCTFail("Timed out waiting for \(what)")
    }

    private func loaded() async throws -> WebModel {
        let web = WebModel()
        web.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        // The very first load starts WebKit from cold, which takes a build server a while.
        try await wait("the site to load", seconds: 180) {
            (try? await web.view.evaluateJavaScript("typeof go === 'function' && document.querySelector('.wel, .film') !== null")) as? Bool == true
        }
        return web
    }

    func testThePageKnowsItIsInTheApp() async throws {
        let web = try await loaded()
        let name = try await web.view.evaluateJavaScript("window.dreadApp") as? String
        XCTAssertEqual(name, "ios")
        XCTAssertFalse(web.failed)
    }

    func testTonightsPicksReachTheWidget() async throws {
        Tonight.save([])
        let web = try await loaded()
        _ = try? await web.view.evaluateJavaScript("""
        webkit.messageHandlers.dread.postMessage({type: 'tonight', films: [
          {id: 'lake-mungo-2008', t: 'Lake Mungo', y: 2009, m: 91, on: 'Prime Video', w: 'A family haunted.', p: '/icon-180.png'},
          {id: '../../etc', t: 'Bad address', y: 2000, m: 50, on: '', w: '', p: ''},
          {id: 'ringu-1998', t: 'Ring', y: 1998, m: 88, on: 'Shudder', w: 'A cursed tape.', p: 'https://example.com/x.png'}]}); null
        """)
        try await wait("the picks to be saved") { !Tonight.load().isEmpty }
        let picks = Tonight.load()
        XCTAssertEqual(picks.map(\.id), ["lake-mungo-2008", "ringu-1998"], "an address that isn't a film's is left out")
        XCTAssertEqual(picks[0].place, "Prime Video")
        XCTAssertEqual(picks[0].match, 91)
        XCTAssertNotNil(Tonight.posterData(picks[0]), "the poster is kept for the widget")
        XCTAssertNil(picks[1].poster, "pictures only come from the site")
        XCTAssertEqual(picks[0].link.absoluteString, "dreadlist://film/lake-mungo-2008")
    }

    /// Draws the widget with a real poster. The pictures end up with the workflow's screenshots.
    func testTheWidgetDraws() async throws {
        let (webp, _) = try await URLSession.shared.data(from: URL(string: "https://dreadlist.co.uk/p/tm42679.webp")!)
        let jpeg = try XCTUnwrap(UIImage(data: webp)?.jpegData(compressionQuality: 0.9), "the site's posters can be read")
        let pick = Pick(id: "lake-mungo-2008", title: "Lake Mungo", year: 2009, match: 91, place: "Prime Video",
                        pitch: "Australian mockumentary about a family haunted after their teenage daughter drowns.",
                        poster: Tonight.keepPoster(jpeg, for: "lake-mungo-2008"))
        for (name, family, size) in [("small", WidgetFamily.systemSmall, CGSize(width: 158, height: 158)), ("medium", .systemMedium, CGSize(width: 338, height: 158))] {
            let card = TonightCard(pick: pick, family: family).padding(16).frame(width: size.width, height: size.height)
                .background(TonightCard.paper).clipShape(RoundedRectangle(cornerRadius: 22))
            let drawing = ImageRenderer(content: card)
            drawing.scale = 3
            let png = try XCTUnwrap(drawing.uiImage?.pngData())
            try png.write(to: URL(fileURLWithPath: "/tmp/dread-widget-\(name).png"))
        }
    }

    func testAWidgetTapOpensTheFilm() async throws {
        let web = try await loaded()
        web.open(URL(string: "dreadlist://film/lake-mungo-2008")!)
        try await wait("the film's details") {
            (try? await web.view.evaluateJavaScript("(d => d.open && d.textContent.includes('Lake Mungo'))(document.getElementById('filmDlg'))")) as? Bool == true
        }
        web.open(URL(string: "dreadlist://want")!)
        try await wait("the watchlist") { web.view.url?.fragment == "want" }
        // Not a film's address: ignored.
        web.open(URL(string: "dreadlist://film/x')%3Balert(1)")!)
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(web.view.url?.fragment, "want")
    }

    func testChoosingAThemeReachesTheStatusBar() async throws {
        let web = try await loaded()
        _ = try? await web.view.evaluateJavaScript("webkit.messageHandlers.dread.postMessage({type: 'theme', v: 'dark'}); null")
        try await wait("dark") { web.scheme == .dark }
        _ = try? await web.view.evaluateJavaScript("webkit.messageHandlers.dread.postMessage({type: 'theme', v: 'auto'}); null")
        try await wait("matching the phone") { web.scheme == nil }
    }
}
