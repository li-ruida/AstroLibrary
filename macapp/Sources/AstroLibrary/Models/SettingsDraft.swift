import Foundation

enum FolderKind {
    case source, destination, edited
}

struct SettingsDraft: Equatable {
    var source = ""
    var destination = ""
    var editedSource = ""
    var galleryMode = "auto"
    var exportScope = "all"
    var mergeTargets = true
    var port = 8765
    var authEnabled = false
    var authWasEnabled = false
    var authUsername = ""
    var authPassword = ""
    var r2Enabled = false
    var r2AutoUpload = false
    var accountId = ""
    var bucket = ""
    var accessKeyId = ""
    var secretAccessKey = ""
    var secretConfigured = false
    var publicBaseURL = ""
    var keyPrefix = "astrolibrary/previews"

    init(settings: AppSettings?) {
        guard let settings else { return }
        source = settings.libraryPath
        destination = settings.destination
        editedSource = settings.editedSource
        galleryMode = settings.galleryMode
        exportScope = settings.exportScope
        mergeTargets = settings.mergeTargets
        port = settings.port
        authEnabled = settings.authEnabled
        authWasEnabled = settings.authEnabled
        authUsername = settings.authUsername
        r2Enabled = settings.r2.enabled
        r2AutoUpload = settings.r2.autoUpload
        accountId = settings.r2.accountId
        bucket = settings.r2.bucket
        accessKeyId = settings.r2.accessKeyId
        secretConfigured = settings.r2.secretConfigured
        publicBaseURL = settings.r2.publicBaseUrl
        keyPrefix = settings.r2.keyPrefix
    }

    var r2Update: R2Update {
        R2Update(
            enabled: r2Enabled,
            autoUpload: r2AutoUpload,
            accountId: accountId,
            bucket: bucket,
            accessKeyId: accessKeyId,
            secretAccessKey: secretAccessKey,
            publicBaseUrl: publicBaseURL,
            keyPrefix: keyPrefix
        )
    }

    var settingsUpdate: SettingsUpdate {
        SettingsUpdate(
            libraryPath: source,
            destination: destination,
            editedSource: editedSource,
            galleryMode: galleryMode,
            exportScope: exportScope,
            mergeTargets: mergeTargets,
            port: port,
            r2: r2Update
        )
    }
}
