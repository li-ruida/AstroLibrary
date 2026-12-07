import SwiftUI

struct GeneralSettings: View {
    @AppStorage(GalleryAppearance.defaultsKey) private var appearance: GalleryAppearance = .system
    @Binding var draft: SettingsDraft
    let chooseFolder: (FolderKind) -> Void
    let save: () -> Void
    let isWorking: Bool

    var body: some View {
        Form {
            Section("外观") {
                Picker("界面外观", selection: $appearance) {
                    Text("跟随系统").tag(GalleryAppearance.system)
                    Text("浅色").tag(GalleryAppearance.light)
                    Text("深色").tag(GalleryAppearance.dark)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .onChange(of: appearance) { _, value in NSApp.appearance = value.nativeAppearance }
            }

            Section("图库") {
                pathRow("图库目录", path: $draft.source) { chooseFolder(.source) }
                    .help("包含所选文件夹及其子目录中的照片。")
                pathRow("精选成片目录", path: $draft.editedSource) { chooseFolder(.edited) }
                    .help("存放处理后的 JPG、PNG 或 TIFF，可独立于原始图库浏览。")
                Picker("默认照片版本", selection: $draft.galleryMode) {
                    Text("FIT 优先").tag("auto")
                    Text("原始图像").tag("source")
                    Text("精选成片").tag("edited")
                }
                Toggle("每个目标只展示一张代表图", isOn: $draft.mergeTargets)
                    .help("只改变显示方式，原始文件保持不变。")
            }

            Section("导出副本") {
                pathRow("保存目录", path: $draft.destination) { chooseFolder(.destination) }
                Picker("导出范围", selection: $draft.exportScope) {
                    Text("全部文件（含 SUB）").tag("all")
                    Text("仅单张成片（不含 SUB）").tag("single")
                }
            }

            Section("本地服务") {
                TextField("端口", value: $draft.port, format: .number.grouping(.never))
                if !(1024...65535).contains(draft.port) {
                    Text("请输入 1024–65535 之间的端口。").font(.caption).foregroundStyle(.red)
                }
                Text("修改端口后需重启 App。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            HStack {
                Spacer()
                Button("保存设置", action: save)
                    .buttonStyle(.borderedProminent)
                    .disabled(isWorking || !(1024...65535).contains(draft.port))
            }
        }
        .formStyle(.grouped)
        .padding(.top, 12)
    }

    @ViewBuilder
    private func pathRow(_ title: String, path: Binding<String>, choose: @escaping () -> Void) -> some View {
        LabeledContent(title) {
            HStack {
                TextField(title, text: path)
                    .textFieldStyle(.roundedBorder)
                    .labelsHidden()
                    .multilineTextAlignment(.leading)
                Button("选择…", action: choose)
            }
            .frame(maxWidth: 410)
        }
    }
}

struct CloudSettings: View {
    @Binding var draft: SettingsDraft
    let test: () -> Void
    let sync: () -> Void
    let save: () -> Void
    let isWorking: Bool

    var body: some View {
        Form {
            Section("Cloudflare R2 预览同步") {
                Toggle("启用 R2 存储", isOn: $draft.r2Enabled)
                Toggle("扫描后自动增量上传", isOn: $draft.r2AutoUpload)
                    .disabled(!draft.r2Enabled)
                Text("仅上传最长边 1600 px、已清理元数据的 JPEG 预览；不会上传 FIT、SUB 逐帧或原图。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("连接") {
                TextField("Account ID", text: $draft.accountId)
                TextField("Bucket", text: $draft.bucket)
                TextField("Access Key ID", text: $draft.accessKeyId)
                SecureField(draft.secretConfigured ? "Secret Access Key（留空以保留）" : "Secret Access Key", text: $draft.secretAccessKey)
                TextField("公开访问地址（可选）", text: $draft.publicBaseURL)
                TextField("对象前缀", text: $draft.keyPrefix)
            }

            HStack {
                Button("测试连接", action: test)
                    .disabled(isWorking)
                Button("立即同步", action: sync)
                    .disabled(isWorking || !draft.r2Enabled)
                Spacer()
                Button("保存设置", action: save)
                    .buttonStyle(.borderedProminent)
                    .disabled(isWorking)
            }
        }
        .formStyle(.grouped)
        .padding(.top, 12)
    }
}

struct SecuritySettings: View {
    @Binding var draft: SettingsDraft
    let save: () -> Void
    let isWorking: Bool

    var body: some View {
        Form {
            Section("网页账号保护") {
                Toggle("需要账号密码才能访问图库", isOn: $draft.authEnabled)
                TextField("账号", text: $draft.authUsername)
                    .disabled(!draft.authEnabled)
                SecureField(draft.authWasEnabled ? "新密码（留空以保留）" : "密码（至少 8 位）", text: $draft.authPassword)
                    .disabled(!draft.authEnabled)
            }

            HStack {
                Spacer()
                Button(draft.authEnabled ? "保存账号保护" : "关闭账号保护", action: save)
                    .buttonStyle(.borderedProminent)
                    .disabled(isWorking || (draft.authEnabled && draft.authUsername.trimmingCharacters(in: .whitespaces).isEmpty))
            }
        }
        .formStyle(.grouped)
        .padding(.top, 12)
    }
}
