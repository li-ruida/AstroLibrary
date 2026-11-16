import SwiftUI
import WebKit

enum GalleryLoadState: Equatable {
    case loading, ready, failed(String)
}

/// Navigation and the native bridge share exactly the same origin boundary.
struct GalleryNavigationPolicy {
    let origin: URL

    func allows(_ url: URL) -> Bool {
        url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
            && url.user == nil && url.password == nil
    }
}

struct WebGalleryView: NSViewRepresentable {
    let url: URL
    let reloadToken: Int
    let onLoadState: (GalleryLoadState) -> Void
    let openSettings: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(origin: url, onLoadState: onLoadState, openSettings: openSettings)
    }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.userContentController.add(context.coordinator, name: "openSettings")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.setValue(false, forKey: "drawsBackground")
        context.coordinator.lastReloadToken = reloadToken
        view.load(URLRequest(url: desktopURL))
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.onLoadState = onLoadState
        coordinator.openSettings = openSettings
        if coordinator.policy.origin != url || coordinator.lastReloadToken != reloadToken {
            coordinator.policy = GalleryNavigationPolicy(origin: url)
            coordinator.lastReloadToken = reloadToken
            view.load(URLRequest(url: desktopURL))
        }
    }

    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
        view.navigationDelegate = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: "openSettings")
        view.stopLoading()
    }

    private var desktopURL: URL {
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "desktop", value: "1")]
        return components.url!
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private let downloads = GalleryDownloadDelegate()
        var lastReloadToken = 0
        var policy: GalleryNavigationPolicy
        var onLoadState: (GalleryLoadState) -> Void
        var openSettings: () -> Void

        init(origin: URL, onLoadState: @escaping (GalleryLoadState) -> Void, openSettings: @escaping () -> Void) {
            policy = GalleryNavigationPolicy(origin: origin)
            self.onLoadState = onLoadState
            self.openSettings = openSettings
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "openSettings", message.frameInfo.isMainFrame,
                  let url = message.frameInfo.request.url, policy.allows(url) else { return }
            openSettings()
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            onLoadState(.loading)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onLoadState(.ready)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            onLoadState(.failed("图库页面已停止响应，可重新载入继续浏览。"))
        }

        private func failed(_ error: Error) {
            guard (error as NSError).code != NSURLErrorCancelled else { return }
            onLoadState(.failed("无法载入图库页面：\(error.localizedDescription)"))
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = downloads
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
            if policy.allows(url) {
                decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
            } else {
                if navigationAction.navigationType == .linkActivated,
                   ["https", "http"].contains(url.scheme ?? "") {
                    NSWorkspace.shared.open(url)
                }
                decisionHandler(.cancel)
            }
        }
    }
}
