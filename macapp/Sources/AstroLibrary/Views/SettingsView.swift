import SwiftUI

struct SettingsView: View {
    @ObservedObject var model: AppModel
    @State private var draft: SettingsDraft?
    @State private var savedDraft: SettingsDraft?

    var body: some View {
        Group {
            if model.isReady, model.settings != nil {
                settingsTabs
            } else {
                ContentUnavailableView {
                    Label("设置暂不可用", systemImage: "externaldrive.badge.exclamationmark")
                } description: {
                    Text("请先在图库窗口完成启动或重试连接，设置会在服务就绪后自动显示。")
                }
            }
        }
        .frame(width: 660, height: 560)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !model.notice.isEmpty, model.isReady {
                HStack(spacing: 10) {
                    Text(model.notice).font(.callout).textSelection(.enabled)
                    Spacer(minLength: 0)
                    Button("关闭提示", systemImage: "xmark") { model.notice = "" }
                        .labelStyle(.iconOnly).buttonStyle(.plain)
                }
                .padding(14).background(.regularMaterial)
            }
        }
        .task {
            await model.loadSettings()
            reconcileDraft()
        }
        .onChange(of: model.settings) { _, _ in reconcileDraft() }
    }

    private var settingsTabs: some View {
        TabView {
            GeneralSettings(draft: binding, chooseFolder: chooseFolder, save: save, isWorking: model.isWorking)
                .tabItem { Label("通用", systemImage: "slider.horizontal.3") }

            CacheSettingsView(model: model)
                .tabItem { Label("缓存", systemImage: "internaldrive") }

            SeestarSettingsView(model: model)
                .tabItem { Label("Seestar 导入", systemImage: "square.and.arrow.down") }

            CloudSettings(
                draft: binding,
                test: { Task { await model.testR2(binding.wrappedValue.r2Update) } },
                sync: {
                    Task {
                        let value = binding.wrappedValue
                        if await model.saveSettings(value.settingsUpdate) {
                            resetDraft()
                            await model.syncR2()
                        }
                    }
                },
                save: save,
                isWorking: model.isWorking
            )
            .tabItem { Label("R2 同步", systemImage: "icloud") }

            SecuritySettings(draft: binding, save: saveAuth, isWorking: model.isWorking)
                .tabItem { Label("安全", systemImage: "lock.shield") }
        }
        .disabled(model.isWorking)
    }

    private var binding: Binding<SettingsDraft> {
        Binding(
            get: { draft ?? SettingsDraft(settings: model.settings) },
            set: { draft = $0 }
        )
    }

    private func resetDraft() {
        draft = SettingsDraft(settings: model.settings)
        savedDraft = draft
    }

    private func reconcileDraft() {
        let latest = SettingsDraft(settings: model.settings)
        if draft == nil || draft == savedDraft { draft = latest }
        savedDraft = latest
    }

    private func chooseFolder(_ kind: FolderKind) {
        var value = binding.wrappedValue
        let current: String
        let title: String
        switch kind {
        case .source:
            current = value.source
            title = "选择图库目录（任意照片文件夹）"
        case .destination:
            current = value.destination
            title = "选择照片导出目录"
        case .edited:
            current = value.editedSource
            title = "选择精选成片目录"
        }
        guard let selected = FolderPicker.choose(title: title, initialPath: current) else { return }
        switch kind {
        case .source: value.source = selected
        case .destination: value.destination = selected
        case .edited: value.editedSource = selected
        }
        draft = value
    }

    private func save() {
        Task {
            let value = binding.wrappedValue
            if await model.saveSettings(value.settingsUpdate) {
                resetDraft()
            }
        }
    }

    private func saveAuth() {
        Task {
            let value = binding.wrappedValue
            if await model.updateAuth(enabled: value.authEnabled, username: value.authUsername, password: value.authPassword) {
                draft?.authPassword = ""
                draft?.authWasEnabled = model.settings?.authEnabled ?? false
            }
        }
    }
}
