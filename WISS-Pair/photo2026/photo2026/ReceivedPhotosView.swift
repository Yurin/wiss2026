import SwiftUI
import Photos
import UIKit

@MainActor
struct ReceivedPhotosView: View {
    @Binding var sessionId: String
    let refreshRequest: Int
    var deliveryStatus: String = ""

    @State private var photos: [PhotoFile] = []
    @State private var isLoading = false
    @State private var isSaving = false
    @State private var message: String?
    @State private var deletionCandidates: [PhotoFile] = []
    @State private var showDeleteConfirmation = false
    @State private var fetchID = UUID()
    @State private var savedPhotoURLs: Set<String> = []
    @State private var autoSaveDenied = false


    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !deliveryStatus.isEmpty {
                    VStack(spacing: 8) {
                        if deliveryStatus == "sending" { ProgressView() }
                        Text(deliveryMessage)
                            .font(.subheadline.weight(.semibold))
                            .multilineTextAlignment(.center)
                    }
                    .padding()
                    .frame(maxWidth: .infinity)
                    .background(AppStyle.surface)
                }
                if isLoading {
                    Spacer()
                    ProgressView("写真を読み込み中...")
                    Spacer()
                } else if photos.isEmpty {
                    Spacer()
                    VStack(spacing: 12) {
                        Image(systemName: "photo.on.rectangle.angled")
                            .font(.system(size: 44))
                            .foregroundColor(AppStyle.secondaryText)

                        Text(deliveryStatus == "sending" ? "写真の到着を待っています" : "受信一覧に写真はありません")
                            .font(.headline)

                        Text(deliveryStatus == "sending" ? "撮影者の画面は閉じずにお待ちください。" : "撮影者から届いた写真がここに表示されます")
                            .font(.subheadline)
                            .foregroundColor(.secondary)
                            .multilineTextAlignment(.center)

                        Button("更新") {
                            Task { await fetchPhotos() }
                        }
                        .buttonStyle(AppSecondaryButtonStyle())
                        .padding(.top, 8)
                    }
                    .padding()
                    Spacer()
                } else {
                    ScrollView {
                        LazyVStack(spacing: 16) {
                            ForEach(photos, id: \.filename) { photo in
                                VStack(alignment: .leading, spacing: 10) {
                                    AsyncImage(url: URL(string: photo.url)) { phase in
                                        switch phase {
                                        case .empty:
                                            ZStack {
                                                RoundedRectangle(cornerRadius: 22, style: .continuous)
                                                    .fill(AppStyle.surface)
                                                ProgressView()
                                            }
                                            .frame(height: 240)

                                        case .success(let image):
                                            image
                                                .resizable()
                                                .scaledToFit()
                                                .frame(maxWidth: .infinity)
                                                .background(AppStyle.surface)
                                                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))

                                        case .failure:
                                            ZStack {
                                                RoundedRectangle(cornerRadius: 22, style: .continuous)
                                                    .fill(AppStyle.surface)
                                                Text("画像を読み込めませんでした")
                                                    .foregroundColor(.red)
                                            }
                                            .frame(height: 240)

                                        @unknown default:
                                            EmptyView()
                                        }
                                    }

                                    Text(albumStatusText(photo.albumShareStatus))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    HStack {
                                        Text(photo.filename)
                                            .font(.caption)
                                            .foregroundColor(.secondary)
                                            .lineLimit(1)

                                        Spacer()

                                        Button {
                                            Task {
                                                await saveOnePhoto(photo)
                                            }
                                        } label: {
                                            Text(savedPhotoURLs.contains(photo.url) ? "端末に保存済み" : "写真を保存")
                                                .fontWeight(.semibold)
                                                .padding(.horizontal, 14)
                                                .padding(.vertical, 8)
                                                .background(AppStyle.accent)
                                                .foregroundColor(.black)
                                                .clipShape(Capsule())
                                        }
                                        .disabled(isSaving || savedPhotoURLs.contains(photo.url))

                                        Button(role: .destructive) {
                                            deletionCandidates = [photo]
                                            showDeleteConfirmation = true
                                        } label: {
                                            Label("削除", systemImage: "trash")
                                        }
                                        .disabled(isSaving)
                                    }
                                }
                                .padding(.horizontal, 16)
                            }
                        }
                        .padding(.vertical, 16)
                    }

                    VStack(spacing: 10) {
                        Text("学会アルバムへの共有状況は各写真に表示されます。写真は端末にも保存してください。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)

                        HStack(spacing: 12) {
                            Button {
                                Task { await fetchPhotos() }
                            } label: {
                                Text("更新")
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 14)
                                    .background(AppStyle.elevatedSurface)
                                    .foregroundColor(.primary)
                                    .clipShape(Capsule())
                            }

                            Button {
                                Task {
                                    await saveAllPhotos()
                                }
                            } label: {
                                HStack(spacing: 8) {
                                    if isSaving {
                                        ProgressView()
                                            .tint(AppStyle.primaryText)
                                    }
                                    Text(isSaving ? "保存中..." : "すべての写真を保存")
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                                .background(isSaving ? AppStyle.surface : AppStyle.accent)
                                .foregroundColor(isSaving ? .secondary : .black)
                                .clipShape(Capsule())
                            }
                            .disabled(isSaving || photos.allSatisfy { savedPhotoURLs.contains($0.url) })
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 10)
                    }
                    .padding(.top, 8)
                    .background(AppStyle.background)
                }
                if let message {
                    Text(message)
                        .font(.footnote)
                        .foregroundColor(message.contains("失敗") || message.contains("許可") || message.contains("エラー") ? .red : .secondary)
                        .multilineTextAlignment(.center)
                        .padding()
                }
            }
            .background(AppStyle.background)
            .navigationTitle("届いた写真")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("すべて削除", role: .destructive) {
                        deletionCandidates = photos
                        showDeleteConfirmation = true
                    }
                    .disabled(isSaving || isLoading || photos.isEmpty)
                }
            }
            .confirmationDialog("受信一覧から削除しますか？", isPresented: $showDeleteConfirmation, titleVisibility: .visible) {
                Button("\(deletionCandidates.count)枚を削除", role: .destructive) {
                    removeFromInbox(deletionCandidates, for: sessionId)
                    message = "\(deletionCandidates.count)枚を受信一覧から削除しました"
                    deletionCandidates = []
                }
                Button("キャンセル", role: .cancel) { deletionCandidates = [] }
            } message: {
                Text("未保存の写真も一覧から消えます。写真アプリに保存済みの写真は残ります。")
            }
            .task(id: sessionId) {
                savedPhotoURLs = ReceivedPhotoInbox.savedURLs(sessionId: sessionId)
                await fetchPhotos()
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(5)) } catch { break }
                    if photos.contains(where: { !["not-shared", "complete", "attention", "uncertain"].contains($0.albumShareStatus ?? "not-shared") }) {
                        await fetchPhotos(showLoading: false)
                    }
                }
            }
            .refreshable {
                await fetchPhotos()
            }
            .onChange(of: sessionId) { _, _ in
                photos = []
                showDeleteConfirmation = false
                deletionCandidates = []
                Task { await fetchPhotos() }
            }
            .onChange(of: refreshRequest) { _, _ in
                Task { await fetchPhotos() }
            }
        }
    }

    private func albumStatusText(_ status: String?) -> String {
        switch status {
        case "queued", "pending": return "学会アルバム：共有予約済み"
        case "uploading", "album-adding", "running": return "学会アルバム：送信中"
        case "retry", "failed": return "学会アルバム：再送待ち"
        case "complete", "succeeded": return "学会アルバム：共有済み"
        case "uncertain", "attention": return "学会アルバム：運営の確認が必要です"
        default: return "学会アルバム：未共有"
        }
    }

    private var deliveryMessage: String {
        switch deliveryStatus {
        case "sending": return "写真を受け取っています。このままお待ちください。"
        case "failed": return "写真の送信が止まっています。撮影者の画面で「写真を再送する」を押してください。"
        case "complete": return photos.isEmpty ? "写真の受信確認が完了しました。" : "写真が届きました。端末の写真アプリにも自動で保存します。"
        default: return ""
        }
    }

    private func fetchPhotos(showLoading: Bool = true) async {
        let requestedSession = sessionId
        let requestID = UUID()
        fetchID = requestID
        guard !sessionId.isEmpty else {
            photos = []
            isLoading = false
            message = "セッションIDが設定されていません"
            return
        }

        if showLoading { isLoading = true; message = nil }

        do {
            let photoFiles = try await SessionAPI.shared.fetchPhotos(sessionId: requestedSession)
            guard fetchID == requestID, sessionId == requestedSession else { return }
            // filename にタイムスタンプが入っているので新しい順に並べる
            photos = ReceivedPhotoInbox.visible(photoFiles, sessionId: requestedSession)
                .sorted { $0.filename > $1.filename }
            isLoading = false
            await autoSaveNewPhotos()
        } catch {
            guard fetchID == requestID, sessionId == requestedSession else { return }
            message = "取得エラー: \(error.localizedDescription)"
        }

        isLoading = false
    }

    private func removeFromInbox(_ removed: [PhotoFile], for originalSession: String) {
        ReceivedPhotoInbox.remove(removed, sessionId: originalSession)
        if sessionId == originalSession {
            photos = ReceivedPhotoInbox.visible(photos, sessionId: originalSession)
        }
    }

    /// Saves newly received photos to the Photos library without a button press.
    private func autoSaveNewPhotos() async {
        savedPhotoURLs = ReceivedPhotoInbox.savedURLs(sessionId: sessionId)
        guard !autoSaveDenied, !isSaving, photos.contains(where: { !savedPhotoURLs.contains($0.url) }) else { return }
        guard await requestPhotoAccess() else {
            autoSaveDenied = true
            message = "写真を端末に自動保存するには、設定アプリで写真への追加を許可してください。"
            return
        }
        await saveAllPhotos()
    }

    private func saveOnePhoto(_ photo: PhotoFile) async {
        guard !isSaving else { return }
        let originalSession = sessionId
        guard let url = URL(string: photo.url) else {
            message = "画像URLが不正です"
            return
        }

        isSaving = true
        message = nil

        do {
            let allowed = await requestPhotoAccess()
            guard allowed else {
                isSaving = false
                message = "写真アプリへのアクセスが許可されていないため保存できませんでした。"
                return
            }

            let image = try await downloadImage(from: url)
            try await saveImageToPhotoLibrary(image)
            ReceivedPhotoInbox.markSaved([photo], sessionId: originalSession)
            if sessionId == originalSession { savedPhotoURLs = ReceivedPhotoInbox.savedURLs(sessionId: sessionId) }
            message = "端末に保存しました。"
        } catch {
            message = "保存に失敗しました: \(error.localizedDescription)"
        }

        isSaving = false
    }

    private func saveAllPhotos() async {
        guard !isSaving, !photos.isEmpty else { return }
        let originalSession = sessionId
        let photosToSave = photos.filter { !savedPhotoURLs.contains($0.url) }

        isSaving = true
        message = nil

        do {
            let allowed = await requestPhotoAccess()
            guard allowed else {
                isSaving = false
                message = "写真アプリへのアクセスが許可されていないため保存できませんでした。"
                return
            }

            var images: [UIImage] = []
            for photo in photosToSave {
                guard let url = URL(string: photo.url) else { throw URLError(.badURL) }
                let image = try await downloadImage(from: url)
                images.append(image)
            }

            try await saveImagesToPhotoLibrary(images)
            ReceivedPhotoInbox.markSaved(photosToSave, sessionId: originalSession)
            if sessionId == originalSession { savedPhotoURLs = ReceivedPhotoInbox.savedURLs(sessionId: sessionId) }
            message = "\(images.count)枚を端末に保存しました。"
        } catch {
            message = "保存に失敗しました: \(error.localizedDescription)"
        }

        isSaving = false
    }

    private func downloadImage(from url: URL) async throws -> UIImage {
        let (data, response) = try await URLSession.shared.data(from: url)

        guard let httpResponse = response as? HTTPURLResponse,
              200..<300 ~= httpResponse.statusCode else {
            throw NSError(domain: "DownloadError", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "画像のダウンロードに失敗しました"
            ])
        }

        guard let image = UIImage(data: data) else {
            throw NSError(domain: "ImageDecodeError", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "画像の変換に失敗しました"
            ])
        }

        return image
    }

    private func requestPhotoAccess() async -> Bool {
        let status = PHPhotoLibrary.authorizationStatus(for: .addOnly)

        switch status {
        case .authorized, .limited:
            return true
        case .notDetermined:
            return await withCheckedContinuation { continuation in
                PHPhotoLibrary.requestAuthorization(for: .addOnly) { newStatus in
                    continuation.resume(returning: newStatus == .authorized || newStatus == .limited)
                }
            }
        default:
            return false
        }
    }
    private func saveImageToPhotoLibrary(_ image: UIImage) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            PHPhotoLibrary.shared().performChanges({
                PHAssetChangeRequest.creationRequestForAsset(from: image)
            }) { success, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if success {
                    continuation.resume(returning: ())
                } else {
                    continuation.resume(throwing: NSError(
                        domain: "PhotoSaveError",
                        code: 3,
                        userInfo: [NSLocalizedDescriptionKey: "写真の保存に失敗しました"]
                    ))
                }
            }
        }
    }

    private func saveImagesToPhotoLibrary(_ images: [UIImage]) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            PHPhotoLibrary.shared().performChanges({
                for image in images {
                    PHAssetChangeRequest.creationRequestForAsset(from: image)
                }
            }) { success, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if success {
                    continuation.resume(returning: ())
                } else {
                    continuation.resume(throwing: NSError(
                        domain: "PhotoSaveError",
                        code: 4,
                        userInfo: [NSLocalizedDescriptionKey: "写真の一括保存に失敗しました"]
                    ))
                }
            }
        }
    }
}
