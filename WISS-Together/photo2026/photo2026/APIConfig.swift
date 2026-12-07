import Foundation

enum APIConfig {
    static var appBaseURL: URL { serverURL(defaults: .standard) }

    static func serverURL(defaults: UserDefaults) -> URL {
        // Production credentials and server settings are isolated from research builds.
        let keys = ["WISS_PRODUCTION_SERVER_URL"]
        let values = keys.compactMap { defaults.string(forKey: $0) }
            + keys.compactMap { Bundle.main.object(forInfoDictionaryKey: $0) as? String }
        for value in values {
            guard var url = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
                  ["https", "http"].contains(url.scheme), let host = url.host,
                  host.lowercased() != "configure-server.invalid" else { continue }
            url.path = "/"
            url.query = nil
            url.fragment = nil
            if let result = url.url { return result }
        }
        return URL(string: "https://photo-interface.com")!
    }
}
