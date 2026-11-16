import AppKit
import WebKit

@MainActor
final class GalleryDownloadDelegate: NSObject, WKDownloadDelegate {
    private struct PendingFile {
        let staging: URL
        let destination: URL
        let replacesExisting: Bool
    }

    private var pending = [ObjectIdentifier: PendingFile]()

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard let window = download.webView?.window,
              let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            completionHandler(nil)
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, result == .OK, let url = panel.url else {
                completionHandler(nil)
                return
            }
            // WebKit requires a new file. Keep any confirmed replacement intact
            // until the entire download is available on the same volume.
            let staging = url.deletingLastPathComponent().appendingPathComponent(".astrolibrary-\(UUID().uuidString).part")
            pending[ObjectIdentifier(download)] = PendingFile(staging: staging, destination: url,
                replacesExisting: FileManager.default.fileExists(atPath: url.path))
            completionHandler(staging)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = pending.removeValue(forKey: ObjectIdentifier(download)) else { return }
        do {
            if file.replacesExisting && FileManager.default.fileExists(atPath: file.destination.path) {
                _ = try FileManager.default.replaceItemAt(file.destination, withItemAt: file.staging)
            } else {
                try FileManager.default.moveItem(at: file.staging, to: file.destination)
            }
        } catch {
            try? FileManager.default.removeItem(at: file.staging)
            present(error, in: download.webView?.window)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = pending.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.staging)
        }
        if (error as NSError).code != NSURLErrorCancelled {
            present(error, in: download.webView?.window)
        }
    }

    private func present(_ error: Error, in window: NSWindow?) {
        guard let window else { return }
        let alert = NSAlert(error: error)
        alert.messageText = "未能保存原件"
        alert.beginSheetModal(for: window)
    }
}
