import SwiftUI
import UIKit
import WebKit
import WidgetKit

/// The web view holding dreadlist.co.uk, and the few things the page can't do for itself: buzz the phone, feed the
/// widget, open other apps, save files, and show its confirm and prompt boxes.
@MainActor
final class WebModel: NSObject, ObservableObject {
    static let home = URL(string: "https://dreadlist.co.uk/")!
    @Published var failed = false
    /// Dark or Light when you've chosen one in the page's settings, nil to match the phone. Keeps the status bar readable.
    @Published var scheme: ColorScheme?
    let view: WKWebView
    private var savedFile: URL?
    private let buzz = UIImpactFeedbackGenerator(style: .light)

    override init() {
        let config = WKWebViewConfiguration()
        config.limitsNavigationsToAppBoundDomains = true
        config.applicationNameForUserAgent = "DreadListApp/1.0"
        // Tells the page it's in the app, so it doesn't suggest adding itself to the Home Screen.
        config.userContentController.addUserScript(WKUserScript(source: "window.dreadApp = 'ios';", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(WeakHandler(self), name: "dread")
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsBackForwardNavigationGestures = true
        #if DEBUG
        view.isInspectable = true
        #endif
        view.load(URLRequest(url: Self.home))
    }

    func reload() {
        failed = false
        view.load(URLRequest(url: view.url ?? Self.home))
    }

    /// A site link, or one of ours: dreadlist://film/<id> from the widget, dreadlist://plan and so on.
    func open(_ url: URL) {
        if url.host == Self.home.host, url.scheme == "https" {
            view.load(URLRequest(url: url))
            return
        }
        guard url.scheme == "dreadlist", let host = url.host else { return }
        let id = url.lastPathComponent
        let hash: String
        if host == "film", id.range(of: "^[a-z0-9][a-z0-9-]{0,79}$", options: .regularExpression) != nil {
            hash = "film=\(id)"
        } else if ["for", "browse", "want", "rated", "together", "taste", "plan"].contains(host) {
            hash = host
        } else { return }
        // Already loaded: change the address in place, so nothing reloads. The value is checked above, so it can't break out.
        if view.url?.host == Self.home.host, !view.isLoading {
            view.evaluateJavaScript("typeof go === 'function' && go('#\(hash)')")
        } else {
            view.load(URLRequest(url: URL(string: "https://dreadlist.co.uk/#\(hash)")!))
        }
    }

    // MARK: News from the page

    fileprivate func heard(_ body: Any) {
        guard let message = body as? [String: Any], let type = message["type"] as? String else { return }
        switch type {
        case "buzz":
            buzz.impactOccurred()
        case "theme":
            scheme = ["dark": .dark, "light": .light][message["v"] as? String ?? ""]
        case "tonight":
            guard let films = message["films"] as? [[String: Any]] else { return }
            Task { await saveTonight(films) }
        default:
            break
        }
    }

    private func saveTonight(_ films: [[String: Any]]) async {
        var picks: [Pick] = []
        for film in films.prefix(5) {
            guard let id = film["id"] as? String, id.range(of: "^[a-z0-9][a-z0-9-]{0,79}$", options: .regularExpression) != nil,
                  let title = film["t"] as? String else { continue }
            var pick = Pick(id: id, title: String(title.prefix(200)), year: film["y"] as? Int ?? 0, match: film["m"] as? Int ?? 0,
                            place: String((film["on"] as? String ?? "").prefix(60)), pitch: String((film["w"] as? String ?? "").prefix(300)), poster: nil)
            if let path = film["p"] as? String, path.hasPrefix("/"), let url = URL(string: path, relativeTo: Self.home), url.host == Self.home.host,
               let (data, response) = try? await URLSession.shared.data(from: url), (response as? HTTPURLResponse)?.statusCode == 200,
               data.count < 2_000_000, let image = UIImage(data: data), let jpeg = image.jpegData(compressionQuality: 0.85) {
                pick.poster = Tonight.keepPoster(jpeg, for: id)
            }
            picks.append(pick)
        }
        Tonight.save(picks)
        Tonight.tidy(keeping: picks)
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Native screens on top of the page

    private var top: UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var controller = scene?.keyWindow?.rootViewController
        while let next = controller?.presentedViewController { controller = next }
        return controller
    }

    private func share(_ file: URL) {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        top?.present(sheet, animated: true)
    }
}

extension WebModel: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.shouldPerformDownload { return .download }
        guard let url = action.request.url else { return .cancel }
        if url.host == Self.home.host || ["about", "blob"].contains(url.scheme ?? "") {
            // There's only the one window, so a link meant for a new tab opens here.
            if action.targetFrame == nil { webView.load(URLRequest(url: url)); return .cancel }
            return .allow
        }
        // Everything else belongs elsewhere: Netflix, Prime Video and the rest open their own apps, or Safari.
        if ["https", "http"].contains(url.scheme ?? "") { _ = await UIApplication.shared.open(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { failed = false }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let code = (error as NSError).code
        // Cancelled loads, and ones we turned into downloads, aren't failures.
        if code != NSURLErrorCancelled && code != 102 { failed = webView.backForwardList.currentItem == nil }
    }

    /// iOS sometimes ends a background page to free memory: bring it back instead of showing a blank screen.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
}

/// Files the page makes: a plan for the calendar, a share picture, an export of your ratings.
extension WebModel: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        savedFile = folder.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
        return savedFile
    }

    func downloadDidFinish(_ download: WKDownload) { if let file = savedFile { share(file) } }
}

extension WebModel: WKUIDelegate {
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        _ = await ask(message, input: nil, cancel: false)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await ask(message, input: nil, cancel: true) != nil
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo) async -> String? {
        await ask(prompt, input: defaultText ?? "", cancel: true)
    }

    /// nil when cancelled, the text typed when there's a box, otherwise an empty string.
    private func ask(_ message: String, input: String?, cancel: Bool) async -> String? {
        guard let top else { return nil }
        return await withCheckedContinuation { done in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            if let input { alert.addTextField { $0.text = input } }
            let field = alert.textFields?.first
            if cancel { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: nil) }) }
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume(returning: field?.text ?? "") })
            top.present(alert, animated: true)
        }
    }
}

/// The web view's controller keeps its handlers alive, so it gets one that doesn't keep the model alive in turn. Only
/// the site itself, in the main frame, is listened to.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var model: WebModel?
    init(_ model: WebModel) { self.model = model }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == WebModel.home.host else { return }
        model?.heard(message.body)
    }
}

struct WebView: UIViewRepresentable {
    let web: WebModel
    func makeUIView(context: Context) -> WKWebView { web.view }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
