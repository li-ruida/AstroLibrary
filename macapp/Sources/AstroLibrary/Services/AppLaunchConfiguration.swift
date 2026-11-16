import Foundation

/// Keeps development and acceptance runs isolated from the user's catalog.
struct AppLaunchConfiguration {
    let dataDirectory: URL
    let cacheDirectory: URL?
    let libraryDirectory: URL?
    let destinationDirectory: URL?
    let portOverride: Int?
    let isolated: Bool

    init(arguments: [String] = ProcessInfo.processInfo.arguments,
         home: URL = FileManager.default.homeDirectoryForCurrentUser) throws {
        var values: [String: String] = [:]
        let options: Set<String> = ["--data-dir", "--cache-dir", "--library", "--port"]
        var index = 1
        while index < arguments.count {
            let argument = arguments[index]
            if options.contains(argument) {
                guard index + 1 < arguments.count, !arguments[index + 1].hasPrefix("--") else {
                    throw ServerLaunchError.environment("启动参数 \(argument) 缺少值。")
                }
                values[argument] = arguments[index + 1]
                index += 2
            } else { index += 1 }
        }
        func directory(_ key: String) throws -> URL? {
            guard let value = values[key] else { return nil }
            guard value.hasPrefix("/") else {
                throw ServerLaunchError.environment("\(key) 必须使用绝对路径。")
            }
            return URL(fileURLWithPath: value, isDirectory: true).standardizedFileURL
        }
        isolated = values["--data-dir"] != nil
        dataDirectory = try directory("--data-dir") ?? home.appendingPathComponent("Library/Application Support/AstroLibrary")
        cacheDirectory = try directory("--cache-dir") ?? (isolated ? dataDirectory.appendingPathComponent("cache") : nil)
        let saved = (try? Data(contentsOf: dataDirectory.appendingPathComponent("settings.json")))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let savedLibrary = (saved?["libraryPath"] as? String) ?? (saved?["source"] as? String)
        let needsIsolatedDefault = isolated && (savedLibrary?.isEmpty != false)
        libraryDirectory = try directory("--library") ?? (needsIsolatedDefault ? dataDirectory.appendingPathComponent("library") : nil)
        destinationDirectory = isolated && saved?["destination"] == nil ? dataDirectory.appendingPathComponent("exports") : nil
        if let value = values["--port"] {
            guard let port = Int(value), 1024...65535 ~= port else {
                throw ServerLaunchError.environment("端口必须是 1024–65535 之间的整数。")
            }
            portOverride = port
        } else { portOverride = nil }
    }

    var logURL: URL {
        isolated ? dataDirectory.appendingPathComponent("server.log") : LocalServerController.logURL
    }

    var port: Int {
        if let portOverride { return portOverride }
        guard let data = try? Data(contentsOf: dataDirectory.appendingPathComponent("settings.json")),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let port = object["port"] as? Int, 1024...65535 ~= port else { return 8765 }
        return port
    }

    var backendArguments: [String] {
        var arguments = ["--data-dir", dataDirectory.path]
        if let cacheDirectory { arguments += ["--cache-dir", cacheDirectory.path] }
        if let libraryDirectory { arguments += ["--library", libraryDirectory.path] }
        if let destinationDirectory { arguments += ["--destination", destinationDirectory.path] }
        return arguments
    }
}

struct BackendHealth: Decodable {
    let ok: Bool
    let backend: String
    let protocolVersion: Int

    var isCompatible: Bool { ok && backend == "cpp" && protocolVersion == 1 }
}
