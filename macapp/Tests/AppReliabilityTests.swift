import XCTest
@testable import AstroLibrary

final class AppReliabilityTests: XCTestCase {
    func testIsolatedLaunchNeverUsesUserCatalogOrCache() throws {
        let config = try AppLaunchConfiguration(arguments: ["AstroLibrary", "--data-dir", "/tmp/astro-qa"], home: URL(fileURLWithPath: "/Users/test"))
        XCTAssertEqual(config.dataDirectory.path, "/tmp/astro-qa")
        XCTAssertEqual(config.libraryDirectory?.path, "/tmp/astro-qa/library")
        XCTAssertEqual(config.cacheDirectory?.path, "/tmp/astro-qa/cache")
        XCTAssertEqual(config.destinationDirectory?.path, "/tmp/astro-qa/exports")
        XCTAssertEqual(config.logURL.path, "/tmp/astro-qa/server.log")
        XCTAssertTrue(config.backendArguments.contains("/tmp/astro-qa/library"))
    }

    func testLaunchValidatesParametersAndPreservesPathsWithSpaces() throws {
        XCTAssertThrowsError(try AppLaunchConfiguration(arguments: ["App", "--port", "80"]))
        XCTAssertThrowsError(try AppLaunchConfiguration(arguments: ["App", "--port", "oops"]))
        XCTAssertThrowsError(try AppLaunchConfiguration(arguments: ["App", "--library"]))
        XCTAssertThrowsError(try AppLaunchConfiguration(arguments: ["App", "--data-dir", "relative"]))
        let config = try AppLaunchConfiguration(arguments: ["App", "--data-dir", "/tmp/test", "--library", "/tmp/My Galaxy", "--port", "8899"])
        XCTAssertEqual(config.port, 8899)
        XCTAssertEqual(config.libraryDirectory?.path, "/tmp/My Galaxy")
    }

    func testIsolatedRelaunchPreservesSelectedLibrary() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try Data(#"{"libraryPath":"/tmp/chosen-gallery"}"#.utf8).write(to: root.appendingPathComponent("settings.json"))
        let config = try AppLaunchConfiguration(arguments: ["App", "--data-dir", root.path])
        XCTAssertNil(config.libraryDirectory, "Let the backend load the library selected in settings")
        XCTAssertFalse(config.backendArguments.contains("--library"))
    }

    func testNavigationBridgeRequiresExactOrigin() throws {
        let policy = GalleryNavigationPolicy(origin: try XCTUnwrap(URL(string: "http://127.0.0.1:8899")))
        for candidate in ["http://127.0.0.1:8899/?desktop=1", "http://127.0.0.1:8899/api/library"] {
            XCTAssertTrue(policy.allows(try XCTUnwrap(URL(string: candidate))))
        }
        for candidate in ["http://127.0.0.1:8765", "https://127.0.0.1:8899", "http://localhost:8899", "file:///tmp/a", "http://user@127.0.0.1:8899", "https://example.com"] {
            XCTAssertFalse(policy.allows(try XCTUnwrap(URL(string: candidate))), candidate)
        }
    }

    func testHealthRequiresNativeProtocolRatherThanAnyHTTP200() throws {
        func health(_ text: String) throws -> BackendHealth { try JSONDecoder().decode(BackendHealth.self, from: Data(text.utf8)) }
        XCTAssertTrue(try health(#"{"ok":true,"backend":"cpp","protocolVersion":1}"#).isCompatible)
        XCTAssertFalse(try health(#"{"ok":true,"backend":"other","protocolVersion":1}"#).isCompatible)
        XCTAssertFalse(try health(#"{"ok":false,"backend":"cpp","protocolVersion":1}"#).isCompatible)
        XCTAssertFalse(try health(#"{"ok":true,"backend":"cpp","protocolVersion":2}"#).isCompatible)
        XCTAssertThrowsError(try health("{}"))
    }

    @MainActor
    func testSettingsActionsBeforeStartupDoNotCrashOrReportSuccess() async {
        let model = AppModel()
        let saved = await model.saveSettings(SettingsDraft(settings: nil).settingsUpdate)
        XCTAssertFalse(saved)
        XCTAssertFalse(model.isReady)
        XCTAssertTrue(model.notice.contains("尚未就绪"))
        let authSaved = await model.updateAuth(enabled: false, username: "", password: "")
        XCTAssertFalse(authSaved)
        await model.seestarCleanupAction("preview")
        XCTAssertFalse(model.seestarCleanupPending)
    }
}
