import AppKit

enum GalleryAppearance: String {
    case system, light, dark

    static let defaultsKey = "galleryAppearance"

    var nativeAppearance: NSAppearance? {
        switch self {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }
}
