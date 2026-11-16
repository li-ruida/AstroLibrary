import SwiftUI
import AppKit

struct ContentView: View {
    @ObservedObject var model: AppModel
    @Environment(\.openSettings) private var openSettings
    @State private var galleryLoadState: GalleryLoadState = .loading

    var body: some View {
        Group {
            switch model.serverState {
            case .idle, .starting:
                launchState
            case .ready:
                if let url = model.serverURL {
                    WebGalleryView(url: url, reloadToken: model.reloadToken,
                                   onLoadState: { galleryLoadState = $0 }, openSettings: { openSettings() })
                        .overlay {
                            if case .failed(let message) = galleryLoadState {
                                ContentUnavailableView {
                                    Label("图库页面未能载入", systemImage: "photo.badge.exclamationmark")
                                } description: { Text(message) } actions: {
                                    Button("重新载入") { model.reloadGallery() }.buttonStyle(.borderedProminent)
                                }
                                .frame(maxWidth: .infinity, maxHeight: .infinity).background(.regularMaterial)
                            }
                        }
                        .overlay(alignment: .top) {
                            if galleryLoadState == .loading {
                                ProgressView().controlSize(.small).padding(12).background(.regularMaterial, in: Capsule())
                            }
                        }
                }
            case .failed(let message):
                failureState(message)
            }
        }
        .frame(minWidth: 900, minHeight: 620)
        .toolbar {
            if #available(macOS 26.0, *) {
                ToolbarSpacer(.flexible)
            }
            ToolbarItem(placement: .primaryAction) {
                Button("设置", systemImage: "gearshape") { openSettings() }
                    .keyboardShortcut(",", modifiers: .command)
                    .help("打开 AstroLibrary 设置")
            }
        }
        .modifier(ModernWindowChrome())
    }

    private var launchState: some View {
        VStack(spacing: 16) {
            ProgressView()
                .controlSize(.large)
            Text(model.launchMessage)
                .font(.headline)
            Text("正在连接本地图库，原始照片保持不变")
                .foregroundStyle(.secondary)
        }
    }

    private func failureState(_ message: String) -> some View {
        ContentUnavailableView {
            Label("无法打开 AstroLibrary", systemImage: "exclamationmark.triangle")
        } description: {
            ScrollView {
                Text(message).textSelection(.enabled).frame(maxWidth: 640, alignment: .leading)
            }.frame(maxHeight: 260)
        } actions: {
            Button("重新检测并启动") {
                Task { await model.retryStart() }
            }
            Button("打开设置") { openSettings() }
            Button("查看服务日志") { NSWorkspace.shared.open(model.logURL) }
        }
    }
}

private struct ModernWindowChrome: ViewModifier {
    @ViewBuilder
    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content
                .toolbar(removing: .title)
        } else {
            content
        }
    }
}
