import SwiftUI
import UIKit

struct RemotePhotoView: View {
    let url: URL
    @State private var image: UIImage?
    @State private var failed = false
    @State private var retry = 0

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else if failed {
                VStack(spacing: 8) {
                    Text("画像を読み込めませんでした").font(.caption)
                    Button("再読み込み") { retry += 1 }
                        .buttonStyle(TogetherButtonStyle())
                }
                .padding(8)
                .background(TogetherStyle.surface, in: RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(TogetherStyle.ink)
            } else {
                ProgressView("画像を読み込み中")
            }
        }
        .task(id: "\(url.absoluteString)#\(retry)") {
            await load()
        }
    }

    @MainActor private func load() async {
        image = nil
        failed = false
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        request.cachePolicy = .reloadIgnoringLocalCacheData
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard !Task.isCancelled else { return }
            guard let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let decoded = UIImage(data: data) else {
                failed = true
                return
            }
            image = decoded
        } catch {
            guard !Task.isCancelled else { return }
            failed = true
        }
    }
}
