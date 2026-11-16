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
                .onChange(of: appearance) { _, value in NSApp.appearance = value.nativeAppearance }
            }

            Section("本地目录") {
                pathRow("图库目录", path: $draft.source) { chooseFolder(.source) }
                Text("选择你存放照片的任意文件夹，包含子目录；不要求 MyWorks。Seestar 同步请使用“Seestar 导入”。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                pathRow("导出副本目录", path: $draft.destination) { chooseFolder(.destination) }
                Text("仅在导出副本时使用，不决定图库展示内容。")
                    .font(.caption).foregroundStyle(.secondary)
                pathRow("精选成片目录", path: $draft.editedSource) { chooseFolder(.edited) }
                Text("存放处理并挑选好的 JPG、PNG 或 TIFF，可在图库切换到“精选成片”单独浏览。原始图库离线时仍可使用，建议按目标建立子目录。")
                    .font(.caption).foregroundStyle(.secondary)
            }

            Section("图库") {
                Picker("默认照片版本", selection: $draft.galleryMode) {
                    Text("FIT 优先").tag("auto")
                    Text("原始图像").tag("source")
                    Text("精选成片").tag("edited")
                }
                Picker("导出范围", selection: $draft.exportScope) {
                    Text("全部文件（含 SUB）").tag("all")
                    Text("仅单张成片").tag("single")
                }
                Toggle("每个目标只展示一张代表图", isOn: $draft.mergeTargets)
                Text("只改变图库展示，不会合并或移动磁盘上的文件。")
                    .font(.caption).foregroundStyle(.secondary)
            }

            Section("本地服务") {
                TextField("端口", value: $draft.port, format: .number.grouping(.never))
                if !(1024...65535).contains(draft.port) {
                    Text("请输入 1024–65535 之间的端口。").font(.caption).foregroundStyle(.red)
                }
                Text("服务始终只绑定 127.0.0.1；修改端口后需重新启动 App。")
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
                Text("原生 App 通过一次性本地管理令牌保存设置；令牌只在本次 App 与服务进程中有效，不写入磁盘。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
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
