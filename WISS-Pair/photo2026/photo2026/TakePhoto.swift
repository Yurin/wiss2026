import SwiftUI
import Photos
import CoreImage.CIFilterBuiltins
import UIKit
import AVFoundation

enum TakePhotoPhase {
    case sharingChoice
    case qrAndPreview
    case receivingPhoto
    case receivedPhoto
}

enum SessionDisplayMode: Hashable {
    case qr
    case preview
}

enum WebSocketConnectionState {
    case connecting
    case connected
    case disconnected
    case reconnecting

    var displayText: String {
        switch self {
        case .connecting:
            return "接続中"
        case .connected:
            return "接続済み"
        case .disconnected:
            return "切断"
        case .reconnecting:
            return "再接続中"
        }
    }

    var color: Color {
        switch self {
        case .connected:
            return .green
        case .connecting, .reconnecting:
            return .orange
        case .disconnected:
            return .red
        }
    }
}

struct TakePhoto: View {
    @Binding var selectedIndex: Int
    @Binding var resetID: UUID
    @Binding var sessionId: String
    @Binding var sessionHasEnded: Bool

    let selectedGuides: [GuideItem]
    let roleGuidanceUpdate: RoleGuidanceUpdate?

    @State private var phase: TakePhotoPhase = .sharingChoice
    @State private var albumPolicy: AlbumSharingPolicy?
    @State private var albumAgreed = false
    @State private var isChoosingSharing = false
    @State private var albumChoiceError: String?
    @State private var isVisible = false
    @State private var displayMode: SessionDisplayMode = .qr
    @State private var hasReceivedFirstFrame = false
    @State private var hasEnteredPreview = false
    @State private var showGuideGestureHint = true
    @State private var captureNoticeID: String?
    @State private var shutterPlayer: AVAudioPlayer?
    @State private var photographerJoined = false
    @State private var showGuideAdjustments = false

    @State private var currentGuideIndex: Int = 0
    @State private var subjectGuideType: GuideType = .silhouette
    @State private var photographerGuideType: GuideType = .rectangle
    @State private var overlayOpacity: Double = 0.45
    @State private var showGridOverlay: Bool = true
    @State private var sharedGuideHorizontalOffset: Double = 0.0
    @State private var sharedGuideVerticalOffset: Double = 0.0
    @State private var sharedGuideScale: Double = 1.0
    @State private var guideDragStartHorizontalOffset: Double = 0.0
    @State private var guideDragStartVerticalOffset: Double = 0.0
    @State private var guidePinchStartScale: Double = 1.0
    @State private var previewScrollRequest: Int = 0

    @State private var localSessionID: String = ""
    @State private var connectionState: WebSocketConnectionState = .disconnected
    @State private var remoteImage: UIImage? = nil
    @State private var wsTask: URLSessionWebSocketTask? = nil
    @State private var shouldReconnectWebSocket: Bool = false
    @State private var reconnectWorkItem: DispatchWorkItem? = nil

    private let webAppBaseURL = APIConfig.appBaseURL

    private var sessionURLString: String {
        var components = URLComponents(url: webAppBaseURL, resolvingAgainstBaseURL: false)
        components?.queryItems = [
            URLQueryItem(name: "sessionId", value: localSessionID)
        ]
        return components?.url?.absoluteString ?? webAppBaseURL.absoluteString
    }

    @State private var receivedImages: [UIImage] = []
    @State private var isSavingPhotos: Bool = false
    @State private var isEndingSession: Bool = false
    @State private var saveErrorMessage: String? = nil
    @State private var isUploadingGuide: Bool = false
    @State private var guideShareMessage: String? = nil

    private var currentGuide: GuideItem? {
        guard !selectedGuides.isEmpty,
              currentGuideIndex >= 0,
              currentGuideIndex < selectedGuides.count else {
            return nil
        }
        return selectedGuides[currentGuideIndex]
    }

    private var isWebSocketConnected: Bool {
        connectionState == .connected
    }

    private var subjectGuideImage: UIImage? {
        currentGuide?.guideUIImage(for: subjectGuideType)
    }

    private var photographerGuideImage: UIImage? {
        currentGuide?.photographerGuideUIImage(for: photographerGuideType)
    }

    var body: some View {
        ZStack {
            AppStyle.background
                .ignoresSafeArea()

            switch phase {
            case .sharingChoice:
                albumChoiceView
            case .qrAndPreview:
                qrAndPreviewView
            case .receivingPhoto:
                receivingPhotoView
            case .receivedPhoto:
                receivedPhotoView
            }
        }
        .overlay(alignment: .top) {
            if captureNoticeID != nil {
                Label("撮影しました", systemImage: "camera.fill")
                    .font(.subheadline.bold())
                    .padding(12)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.top, 12)
                    .allowsHitTesting(false)
            }
        }
        .onAppear {
            isVisible = true
            startSession()
        }
        .onDisappear {
            isVisible = false
            disconnectWebSocket()
        }
        .onChange(of: photographerGuideType) { _, _ in
            Task {
                await uploadGuideToSession()
            }
        }
        .onChange(of: currentGuideIndex) { _, _ in
            resetSharedGuideTransform()
            Task {
                await uploadGuideToSession()
            }
        }
    }
}

// MARK: - Views
private extension TakePhoto {

    var albumChoiceView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text("撮影前に、写真の共有を選ぶ")
                    .font(.title2.bold())
                Text("写真は撮影後に端末へ保存できます。学会アルバムへの共有は任意です。")
                if let policy = albumPolicy {
                    Text(policy.text).font(.body)
                    if !policy.ready && policy.accepting {
                        Text("接続先の準備が整うまでは共有待ちとして保管されます。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Button {
                        Task { await chooseAlbumSharing(true) }
                    } label: {
                        Text("同意して、終了時にすべて共有する")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(AppPrimaryButtonStyle())
                    .disabled(isChoosingSharing || !policy.accepting)
                    Button {
                        Task { await chooseAlbumSharing(false) }
                    } label: {
                        Text("共有せずに撮影する（端末保存のみ）")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(AppSecondaryButtonStyle())
                    .disabled(isChoosingSharing)
                } else if albumChoiceError == nil {
                    ProgressView("共有設定を確認しています")
                }
                if isChoosingSharing { ProgressView("設定しています") }
                if let albumChoiceError {
                    Text(albumChoiceError).foregroundStyle(.red)
                    Button("接続を確認してやり直す") { Task { await prepareAlbumChoice() } }
                }
            }
            .padding(24)
            .padding(.bottom, 90)
        }
    }

    var captureStepMessage: String {
        if displayMode == .qr && hasEnteredPreview {
            return "撮影者にQRを読み取り直してもらい、接続後に「カメラ映像に戻る」を押してください。"
        }
        if connectionState == .disconnected || connectionState == .reconnecting {
            return "接続を確認しています。つながらない場合は撮影者にQRを読み取り直してもらってください。"
        }
        if hasReceivedFirstFrame && remoteImage != nil {
            return "お手本を見ながらポーズを合わせましょう。シャッターは撮影者が押します。"
        }
        if photographerJoined {
            return "撮影者が参加しました。撮影者のカメラ映像を待っています。"
        }
        return hasReceivedFirstFrame ? "撮影者の再接続を待っています。" : "撮影する人にQRを読み取ってもらってください。"
    }

    var qrAndPreviewView: some View {
        ScrollViewReader { scrollProxy in
            ScrollView(.vertical, showsIndicators: true) {
                VStack(spacing: 16) {
                    if hasEnteredPreview {
                        Button {
                            displayMode = displayMode == .qr ? .preview : .qr
                        } label: {
                            Label(displayMode == .qr ? "カメラ映像に戻る" : "撮影者をつなぎ直す", systemImage: displayMode == .qr ? "video" : "qrcode")
                        }
                        .buttonStyle(AppSecondaryButtonStyle())
                        .padding(.horizontal, 20)
                    }

                    Group {
                        if displayMode == .qr {
                            qrDisplayView
                        } else {
                            remotePreviewView
                        }
                    }
                    .id("capturePreview")
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, 20)

                    subjectGuidancePanel

                    if !selectedGuides.isEmpty {
                        DisclosureGroup(isExpanded: $showGuideAdjustments) {
                            guideControlsPanel
                            guideShareButton
                            if let guideShareMessage {
                                Text(guideShareMessage)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        } label: {
                            Label("ガイド調整", systemImage: "slider.horizontal.3")
                                .font(.subheadline.bold())
                        }
                        .padding(.horizontal, 20)
                    }

                    VStack(spacing: 8) {

                        Button(role: .destructive) {
                            Task { await endSession() }
                        } label: {
                            if isEndingSession {
                                ProgressView()
                                    .frame(maxWidth: .infinity)
                            } else {
                                Label("撮影を終了して写真を受け取る", systemImage: "xmark.circle.fill")
                                    .frame(maxWidth: .infinity)
                            }
                        }
                        .buttonStyle(AppCompactButtonStyle(destructive: true))
                        .disabled(isEndingSession)

                        if let saveErrorMessage {
                            Text(saveErrorMessage)
                                .font(.footnote)
                                .foregroundColor(.red)
                                .multilineTextAlignment(.center)
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 90)
                }
            }
            .onChange(of: previewScrollRequest) { _, _ in
                withAnimation(.easeInOut(duration: 0.35)) {
                    scrollProxy.scrollTo("capturePreview", anchor: .center)
                }
            }
        }
    }

    @ViewBuilder
    var subjectGuidancePanel: some View {
        if let update = roleGuidanceUpdate {
            VStack(alignment: .leading, spacing: 10) {
                Label("構図の確認", systemImage: "figure.stand")
                    .font(.subheadline.weight(.bold))

                if update.guidanceProgress?.contains(where: { $0.targetRole == "subject" && $0.wasSelected && $0.newlyResolved }) == true {
                    Text("前の修正が完了 → 次の修正")
                        .font(.caption)
                }
                if update.guideId == nil {
                    Text("ガイド情報がないため、指示を表示できません。")
                        .font(.footnote)
                        .foregroundColor(AppStyle.secondaryText)
                } else if update.subjectGuidance.isEmpty {
                    Text("構図の調整は撮影者に案内しています。ポーズはお手本を見ながら合わせてください。")
                        .font(.footnote)
                        .foregroundColor(AppStyle.secondaryText)
                } else {
                    ForEach(update.subjectGuidance) { guidance in
                        HStack(alignment: .top, spacing: 8) {
                            Circle()
                                .fill(guidanceColor(for: guidance.severity))
                                .frame(width: 7, height: 7)
                                .padding(.top, 6)

                            Text(guidance.message)
                                .font(.footnote.weight(.medium))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }

                Divider()

                HStack(spacing: 8) {
                    readyStatusChip("構図", value: update.ready?.framingReady)
                    readyStatusChip("撮影準備", value: update.ready?.captureReady)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.ultraThinMaterial)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(Color.white.opacity(0.18), lineWidth: 1)
            }
            .padding(.horizontal, 20)
            .accessibilityElement(children: .contain)
        }
    }

    func readyStatusChip(_ title: String, value: Bool?) -> some View {
        VStack(spacing: 3) {
            Text(title)
                .font(.caption2)
                .foregroundColor(AppStyle.secondaryText)
            Text(value.map { $0 ? "OK" : "未完了" } ?? "—")
                .font(.caption.weight(.bold))
                .foregroundColor(value == true ? .green : AppStyle.secondaryText)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 7)
        .background(Color.black.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    func guidanceColor(for severity: String?) -> Color {
        switch severity {
        case "high":
            return .red
        case "medium":
            return .orange
        default:
            return .blue
        }
    }

    var guideSelectorView: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(Array(selectedGuides.enumerated()), id: \.element.id) { index, guide in
                    Button {
                        currentGuideIndex = index
                    } label: {
                        VStack(spacing: 6) {
                            if let image = guide.referenceUIImage {
                                Image(uiImage: image)
                                    .resizable()
                                    .aspectRatio(contentMode: .fill)
                                    .frame(width: 72, height: 72)
                                    .clipped()
                                    .clipShape(Circle())
                            } else {
                                RoundedRectangle(cornerRadius: 12)
                                    .fill(Color.gray.opacity(0.15))
                                    .frame(width: 72, height: 72)
                                    .overlay {
                                        Text("画像なし")
                                            .font(.caption2)
                                            .foregroundColor(.secondary)
                                    }
                            }

                            Text(guide.title)
                                .font(.caption2)
                                .lineLimit(1)
                                .frame(width: 72)
                                .foregroundColor(.primary)
                        }
                        .padding(6)
                        .background(currentGuideIndex == index ? AppStyle.elevatedSurface : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .stroke(currentGuideIndex == index ? Color.white : Color.clear, lineWidth: 2)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 20)
        }
    }

    var guideTypeControlView: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                    Text("自分のガイド")
                        .font(.subheadline)
                        .fontWeight(.semibold)

                    Spacer()

                    Picker("自分のガイド", selection: $subjectGuideType) {
                        ForEach(GuideType.allCases) { type in
                            Text(type.displayName).tag(type)
                        }
                    }
                    .pickerStyle(.menu)
            }

            HStack {
                Text("撮影者へ送るガイド")
                    .font(.subheadline)
                    .fontWeight(.semibold)

                Spacer()

                Picker("撮影者へ送るガイド", selection: $photographerGuideType) {
                    ForEach(GuideType.allCases) { type in
                        Text(type == .rectangle ? "人物枠＋シルエット" : type.displayName).tag(type)
                    }
                }
                .pickerStyle(.menu)
                .disabled(isUploadingGuide)
            }

        }
        .padding(12)
        .background(AppStyle.surface)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .stroke(AppStyle.border, lineWidth: 1)
        }
        .padding(.horizontal, 20)
    }

    var guideControlsPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let currentGuide {
                Label("表示中: \(currentGuide.title)", systemImage: "photo")
                    .font(.caption.weight(.bold))
                    .foregroundColor(AppStyle.secondaryText)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            } else {
                Label("ガイドなし", systemImage: "photo")
                    .font(.caption.weight(.bold))
                    .foregroundColor(AppStyle.secondaryText)
            }

            guideSelectionControlView

            guideTypeControlView
                .padding(.horizontal, -20)

            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("ガイド透過")
                        .font(.caption.weight(.bold))
                        .foregroundColor(AppStyle.secondaryText)

                    Slider(value: $overlayOpacity, in: 0.1...1.0)
                        .onChange(of: overlayOpacity) { _, _ in
                            sendGuideTransform()
                        }
                }

                Button {
                    resetSharedGuideTransform()
                    sendGuideTransform()
                } label: {
                    Image(systemName: "arrow.counterclockwise")
                }
                .buttonStyle(AppIconButtonStyle())
                .accessibilityLabel("位置と大きさをリセット")
            }

        }
        .appCard(padding: 12)
        .padding(.horizontal, 20)
    }

    var guideShareButton: some View {
        Button {
            Task {
                await uploadGuideToSession()
            }
        } label: {
            HStack(spacing: 8) {
                if isUploadingGuide {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                }

                Label(isUploadingGuide ? "ガイド共有中" : "ガイド共有を開始", systemImage: "square.and.arrow.up")
                    .frame(maxWidth: .infinity)
            }
        }
        .buttonStyle(AppCompactButtonStyle(filled: photographerGuideImage != nil && !isUploadingGuide))
        .disabled(photographerGuideImage == nil || isUploadingGuide || localSessionID.isEmpty)
    }

    var qrDisplayView: some View {
        VStack(spacing: 20) {
            Spacer()

            Text("撮影する人に読み取ってもらってください")
                .multilineTextAlignment(.center)
                .font(.title3.weight(.black))

            QRCodeView(text: sessionURLString)
                .frame(width: 220, height: 220)

            Text(hasReceivedFirstFrame ? "撮影者の端末でカメラの使用を許可してください。準備できたら上のボタンで映像に戻れます。" : "QRを開いたら、撮影者の端末でカメラの使用を許可してください。撮影者が参加すると自動で映像画面に切り替わります。")
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundColor(.secondary)

            Spacer()
        }
        .frame(maxWidth: .infinity)
        .background(AppStyle.surface)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .stroke(AppStyle.border, lineWidth: 1)
        }
    }

    var remotePreviewView: some View {
        VStack(spacing: 10) {
            GeometryReader { proxy in
                ZStack {
                    RoundedRectangle(cornerRadius: 24, style: .continuous)
                        .fill(Color.black.opacity(0.92))

                    if let remoteImage {
                        ZStack {
                            Image(uiImage: remoteImage)
                                .resizable()
                                .scaledToFit()
                                .frame(maxWidth: .infinity, maxHeight: .infinity)

                            if let guideImage = subjectGuideImage {
                                Image(uiImage: guideImage)
                                    .resizable()
                                    .scaledToFit()
                                    .scaleEffect(sharedGuideScale)
                                    .offset(
                                        x: sharedGuideHorizontalOffset * proxy.size.width,
                                        y: sharedGuideVerticalOffset * proxy.size.height
                                    )
                                    .opacity(overlayOpacity)
                                    .contentShape(Rectangle())
                                    .gesture(
                                        guideDragGesture(in: proxy.size)
                                            .simultaneously(with: guidePinchGesture)
                                    )
                            }

                            if showGridOverlay {
                                CameraGridOverlay()
                                    .allowsHitTesting(false)
                            }

                            referencePreviewOverlay
                            gridToggleButton
                            if showGuideGestureHint && subjectGuideImage != nil {
                                VStack {
                                    Spacer()
                                    Button {
                                        showGuideGestureHint = false
                                    } label: {
                                        HStack(spacing: 8) {
                                            Text("指で位置や大きさを調整できます")
                                                .font(.footnote.weight(.semibold))
                                            Image(systemName: "xmark.circle.fill")
                                        }
                                        .foregroundStyle(.primary)
                                        .padding(12)
                                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                                        .overlay(alignment: .top) {
                                            Image(systemName: "arrowtriangle.up.fill")
                                                .foregroundStyle(.white.opacity(0.9))
                                                .offset(y: -10)
                                        }
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("指で位置や大きさを調整できます。タップして閉じる")
                                    .padding(.horizontal, 12)
                                    .padding(.bottom, 20)
                                }
                            }
                        }
                    } else {
                        VStack(spacing: 12) {
                            Image(systemName: isWebSocketConnected ? "video.fill" : "antenna.radiowaves.left.and.right")
                                .font(.system(size: 40))
                                .foregroundColor(.white)

                            Text(isWebSocketConnected ? "ライブ映像を待機中" : connectionState.displayText)
                                .foregroundColor(.white)

                            if let currentGuide {
                                Text("ガイド: \(currentGuide.title)")
                                    .font(.footnote)
                                    .foregroundColor(.white.opacity(0.8))
                            }
                        }

                        if showGridOverlay {
                            CameraGridOverlay()
                                .allowsHitTesting(false)
                        }

                        referencePreviewOverlay
                        gridToggleButton
                    }
                }
            }
            .aspectRatio(3.0 / 4.0, contentMode: .fit)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .stroke(AppStyle.border, lineWidth: 1)
            }

            if remoteImage != nil {
                Text("撮影者の映像を表示しています")
                    .font(.subheadline)
                    .foregroundColor(AppStyle.success)
            } else {
                Text(captureStepMessage)
                    .font(.subheadline)
                    .foregroundColor(connectionState.color)
            }
        }
    }

    var guideSelectionControlView: some View {
        HStack {
            Text("表示するガイド")
                .font(.subheadline)
                .fontWeight(.semibold)

            Spacer()

            if selectedGuides.count > 1 {
                Picker("表示するガイド", selection: $currentGuideIndex) {
                    ForEach(Array(selectedGuides.enumerated()), id: \.element.id) { index, guide in
                        Text(guide.title).tag(index)
                    }
                }
                .pickerStyle(.menu)
            } else {
                Text(currentGuide?.title ?? "ガイドなし")
                    .font(.subheadline.weight(.bold))
                    .foregroundColor(AppStyle.secondaryText)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
        .padding(12)
        .background(AppStyle.surface)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .stroke(AppStyle.border, lineWidth: 1)
        }
    }

    var referencePreviewOverlay: some View {
        GeometryReader { proxy in
            if let image = currentGuide?.referenceUIImage {
                let width = min(108, max(72, proxy.size.width * 0.24))
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
                    .frame(width: width, height: width * 4 / 3)
                    .clipped()
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay {
                        RoundedRectangle(cornerRadius: 10)
                            .strokeBorder(Color.white.opacity(0.9), lineWidth: 2)
                    }
                    .shadow(color: .black.opacity(0.3), radius: 5, x: 0, y: 2)
                    .padding(12)
                    .accessibilityLabel("お手本写真")
            }
        }
        .allowsHitTesting(false)
    }

    var gridToggleButton: some View {
        VStack {
            HStack {
                Spacer()

                Button {
                    showGridOverlay.toggle()
                } label: {
                    Image(systemName: showGridOverlay ? "square.grid.3x3.fill" : "square.grid.3x3")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(Color.black.opacity(0.48))
                        .clipShape(Circle())
                        .overlay {
                            Circle().stroke(Color.white.opacity(0.18), lineWidth: 1)
                        }
                }
                .accessibilityLabel(showGridOverlay ? "グリッド線を消す" : "グリッド線を出す")
            }

            Spacer()
        }
        .padding(10)
    }

    var receivingPhotoView: some View {
        VStack(spacing: 20) {
            Spacer()

            ProgressView()
                .scaleEffect(1.2)

            Text("相手が撮った写真を受信しています")
                .font(.title3)
                .bold()

            Text("少しお待ちください")
                .foregroundColor(.secondary)

            Spacer()
        }
        .padding()
    }

    var receivedPhotoView: some View {
        VStack(spacing: 20) {
            Spacer()

            Text("受信した写真")
                .font(.title2)
                .bold()

            if receivedImages.isEmpty {
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(AppStyle.surface)
                    .frame(height: 300)
                    .overlay {
                        Text("写真がありません")
                            .foregroundColor(.secondary)
                    }
                    .padding(.horizontal, 20)
            } else {
                TabView {
                    ForEach(Array(receivedImages.enumerated()), id: \.offset) { _, image in
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .frame(maxHeight: 420)
                            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                            .padding(.horizontal, 20)
                    }
                }
                .frame(height: 450)
                .tabViewStyle(.page)

                Text("\(receivedImages.count)枚受信しました")
                    .foregroundColor(.secondary)
            }

            if let saveErrorMessage {
                Text(saveErrorMessage)
                    .font(.footnote)
                    .foregroundColor(.red)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 20)
            }
            Spacer()
        }
    }
}

// MARK: - Actions
private extension TakePhoto {

    func enterPreviewOnce() {
        guard !hasEnteredPreview else { return }
        hasEnteredPreview = true
        displayMode = .preview
        previewScrollRequest += 1
    }

    func receiveFirstFrame(_ image: UIImage) {
        remoteImage = image
        photographerJoined = true
        hasReceivedFirstFrame = true
        enterPreviewOnce()
    }

    func startSession() {
        if currentGuideIndex >= selectedGuides.count {
            currentGuideIndex = 0
        }

        if sessionId.isEmpty || sessionHasEnded {
            localSessionID = UUID().uuidString
        } else {
            localSessionID = sessionId
        }
        sessionId = localSessionID
        sessionHasEnded = false
        connectionState = .connecting
        remoteImage = nil
        displayMode = .qr
        hasReceivedFirstFrame = false
        hasEnteredPreview = false
        showGuideGestureHint = true
        photographerJoined = false
        showGuideAdjustments = false
        receivedImages = []
        saveErrorMessage = nil
        phase = .sharingChoice
        albumPolicy = nil
        albumChoiceError = nil
        showGridOverlay = true
        shouldReconnectWebSocket = true

        Task { await prepareAlbumChoice() }
    }

    @MainActor
    func prepareAlbumChoice() async {
        let requestedSession = localSessionID
        albumChoiceError = nil
        do {
            let policy = try await SessionAPI.shared.albumSharingPolicy(sessionId: requestedSession)
            guard localSessionID == requestedSession, isVisible else { return }
            albumPolicy = policy
            if let agreed = policy.consent {
                albumAgreed = agreed
                beginCapture()
            }
        } catch {
            albumChoiceError = "サーバーに接続できません。通信状態とサーバーURLを確認してください。"
        }
    }

    @MainActor
    func chooseAlbumSharing(_ agreed: Bool) async {
        guard let policy = albumPolicy, !isChoosingSharing else { return }
        let requestedSession = localSessionID
        isChoosingSharing = true
        albumChoiceError = nil
        defer { isChoosingSharing = false }
        do {
            try await SessionAPI.shared.setAlbumConsent(sessionId: requestedSession, agreed: agreed, version: policy.version)
            guard localSessionID == requestedSession, isVisible else { return }
            albumAgreed = agreed
            beginCapture()
        } catch { albumChoiceError = "共有設定を保存できませんでした。接続を確認してやり直してください。" }
    }

    func beginCapture() {
        phase = .qrAndPreview
        connectWebSocket()
        if photographerGuideImage != nil { Task { await uploadGuideToSession() } }
    }

    func connectWebSocket(isReconnect: Bool = false) {
        reconnectWorkItem?.cancel()
        reconnectWorkItem = nil
        disconnectWebSocket(allowReconnect: true)
        connectionState = isReconnect ? .reconnecting : .connecting
        shouldReconnectWebSocket = true

        var components = URLComponents(url: APIConfig.wsBaseURL, resolvingAgainstBaseURL: false)
        components?.queryItems = [
            URLQueryItem(name: "sessionId", value: localSessionID),
            URLQueryItem(name: "role", value: "receiver")
        ]

        guard let url = components?.url else {
            print("Invalid WebSocket URL")
            DispatchQueue.main.async {
                self.connectionState = .disconnected
            }
            return
        }

        let task = URLSession.shared.webSocketTask(with: url)
        wsTask = task

        print("Connecting to WebSocket: \(url.absoluteString)")
        task.resume()

        // Start reading immediately: waiting for a ping reply can stall the
        // receive loop even after the server has accepted this connection.
        receiveWebSocketMessage(from: task)
    }

    func disconnectWebSocket(allowReconnect: Bool = false) {
        shouldReconnectWebSocket = allowReconnect
        if !allowReconnect {
            reconnectWorkItem?.cancel()
            reconnectWorkItem = nil
        }
        let wasConnected = connectionState == .connected
        if !allowReconnect {
            connectionState = .disconnected
        }
        wsTask?.cancel(with: .goingAway, reason: nil)
        wsTask = nil
        if wasConnected {
            print("WebSocket disconnected")
        }
    }

    func receiveWebSocketMessage(from task: URLSessionWebSocketTask) {
        task.receive {result in

            switch result {
            case .failure(let error):
                print("WebSocket receive error: \(error)")
                DispatchQueue.main.async {
                    guard self.wsTask === task else { return }
                    self.wsTask = nil
                    self.connectionState = .disconnected
                    self.remoteImage = nil

                    self.scheduleReconnect()
                }

            case .success(let message):
                DispatchQueue.main.async {
                    guard self.wsTask === task else { return }
                    if self.connectionState != .connected {
                        self.connectionState = .connected
                        self.sendGuideTransform()
                    }
                }
                var imageProcessed = false

                switch message {
                case .data(let data):
                    if let image = UIImage(data: data) {
                        DispatchQueue.main.async {
                            guard self.wsTask === task else { return }
                            self.receiveFirstFrame(image)
                        }
                        imageProcessed = true
                    } else {
                        print("Failed to convert data to UIImage")
                    }

                case .string(let text):
                    if let data = text.data(using: .utf8),
                       let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                       event["type"] as? String == "photo-captured",
                       let captureID = event["captureId"] as? String {
                        DispatchQueue.main.async {
                            guard self.wsTask === task, self.isVisible,
                                  self.captureNoticeID != captureID else { return }
                            self.captureNoticeID = captureID
                            if let url = Bundle.main.url(forResource: "shutter", withExtension: "wav") {
                                self.shutterPlayer = try? AVAudioPlayer(contentsOf: url)
                                self.shutterPlayer?.play()
                            }
                            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                                if self.captureNoticeID == captureID { self.captureNoticeID = nil }
                            }
                        }
                    }
                    if let json = text.data(using: .utf8),
                       let state = try? JSONDecoder().decode(PhotographerPresence.self, from: json),
                       state.type == "photographer-state" {
                        DispatchQueue.main.async {
                            guard self.wsTask === task else { return }
                            self.photographerJoined = state.joined
                            if state.joined { self.enterPreviewOnce() }
                            if !state.streaming { self.remoteImage = nil }
                        }
                    }
                    if let data = Data(base64Encoded: text),
                       let image = UIImage(data: data) {
                        DispatchQueue.main.async {
                            guard self.wsTask === task else { return }
                            self.receiveFirstFrame(image)
                        }
                        imageProcessed = true
                    }

                @unknown default:
                    break
                }

                if imageProcessed {
                    DispatchQueue.main.async {
                        guard self.wsTask === task else { return }
                        self.connectionState = .connected
                    }
                }

                // Continue receiving
                DispatchQueue.main.async {
                    guard self.wsTask === task else { return }
                    self.receiveWebSocketMessage(from: task)
                }
            }
        }
    }

    func scheduleReconnect() {
        guard shouldReconnectWebSocket, phase == .qrAndPreview else { return }

        connectionState = .reconnecting
        reconnectWorkItem?.cancel()
        let workItem = DispatchWorkItem {
            guard self.shouldReconnectWebSocket, self.phase == .qrAndPreview else { return }
            self.reconnectWorkItem = nil
            print("Attempting to reconnect WebSocket")
            self.connectWebSocket(isReconnect: true)
        }
        reconnectWorkItem = workItem
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: workItem)
    }

    func uploadGuideToSession() async {
        guard let guideImage = photographerGuideImage,
              !localSessionID.isEmpty else {
            guideShareMessage = "共有するガイドがありません。"
            return
        }

        isUploadingGuide = true
        guideShareMessage = nil

        do {
            let url = try await SessionAPI.shared.uploadGuide(
                sessionId: localSessionID,
                image: guideImage,
                guideId: currentGuide?.guideId,
                featuresUrl: currentGuide?.featuresUrl
            )
            if let url = url {
                guideShareMessage = "ガイドを共有しました。"
                print("Guide URL: \(url)")
                sendGuideTransform()
                previewScrollRequest += 1

            } else {
                guideShareMessage = "ガイド共有に失敗しました。"
            }
        } catch {
            guideShareMessage = "ガイド共有中にエラーが発生しました。"
            print("guide upload error: \(error)")
        }

        isUploadingGuide = false
    }

    @MainActor
    func endSession() async {
        guard !isEndingSession else { return }
        isEndingSession = true
        saveErrorMessage = nil

        do {
            try await SessionAPI.shared.endSession(sessionId: localSessionID)
            shouldReconnectWebSocket = false
            disconnectWebSocket()
            sessionHasEnded = true

            selectedIndex = TabbarItem.receivedPhotos.rawValue
        } catch {
            saveErrorMessage = "セッション終了を通知できませんでした。通信状態を確認して、もう一度お試しください。"
            print("session end error: \(error)")
        }

        isEndingSession = false
    }

    func returnToPhotoTop() {
        resetTakePhotoState()

        DispatchQueue.main.async {
            selectedIndex = TabbarItem.photo.rawValue
            resetID = UUID()
        }
    }

    func resetTakePhotoState() {
        phase = .qrAndPreview
        displayMode = .qr
        currentGuideIndex = 0
        localSessionID = sessionId
        sessionId = localSessionID
        connectionState = .disconnected
        receivedImages = []
        saveErrorMessage = nil
        isSavingPhotos = false
        overlayOpacity = 0.45
        showGridOverlay = true
        resetSharedGuideTransform()
        shouldReconnectWebSocket = false
    }

    func resetSharedGuideTransform() {
        sharedGuideHorizontalOffset = 0.0
        sharedGuideVerticalOffset = 0.0
        sharedGuideScale = 1.0
        overlayOpacity = 0.45
        guideDragStartHorizontalOffset = 0.0
        guideDragStartVerticalOffset = 0.0
        guidePinchStartScale = 1.0
    }

    func constrainedGuideOffset(_ value: Double) -> Double {
        min(0.5, max(-0.5, value))
    }

    func constrainedGuideScale(_ value: Double) -> Double {
        min(1.8, max(0.5, value))
    }

    func guideDragGesture(in size: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                guard size.width > 0, size.height > 0 else { return }

                sharedGuideHorizontalOffset = constrainedGuideOffset(
                    guideDragStartHorizontalOffset + Double(value.translation.width / size.width)
                )
                sharedGuideVerticalOffset = constrainedGuideOffset(
                    guideDragStartVerticalOffset + Double(value.translation.height / size.height)
                )
                sendGuideTransform()
            }
            .onEnded { _ in
                guideDragStartHorizontalOffset = sharedGuideHorizontalOffset
                guideDragStartVerticalOffset = sharedGuideVerticalOffset
                sendGuideTransform()
            }
    }

    var guidePinchGesture: some Gesture {
        MagnificationGesture()
            .onChanged { value in
                sharedGuideScale = constrainedGuideScale(guidePinchStartScale * Double(value))
                sendGuideTransform()
            }
            .onEnded { _ in
                guidePinchStartScale = sharedGuideScale
                sendGuideTransform()
            }
    }

    func sendGuideTransform() {
        guard let task = wsTask,
              connectionState == .connected else { return }

        let payload: [String: Any] = [
            "type": "guide-transform",
            "offsetX": sharedGuideHorizontalOffset,
            "offsetY": sharedGuideVerticalOffset,
            "scale": sharedGuideScale,
            "opacity": overlayOpacity
        ]

        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else {
            return
        }

        task.send(.string(text)) { error in
            if let error {
                print("guide transform send error: \(error)")
            }
        }

    }


}

// MARK: - QR Code
struct QRCodeView: View {
    let text: String

    private let context = CIContext()
    private let filter = CIFilter.qrCodeGenerator()

    var body: some View {
        Group {
            if let image = generateQRCode(from: text) {
                Image(uiImage: image)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .padding(16)
                    .background(Color.white)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            } else {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(Color.white)
                    .overlay {
                        Text("QR生成に失敗しました")
                            .foregroundColor(.secondary)
                    }
            }
        }
    }

    private func generateQRCode(from string: String) -> UIImage? {
        let data = Data(string.utf8)
        filter.setValue(data, forKey: "inputMessage")

        guard let outputImage = filter.outputImage else {
            return nil
        }

        let transform = CGAffineTransform(scaleX: 10, y: 10)
        let scaledImage = outputImage.transformed(by: transform)

        guard let cgImage = context.createCGImage(scaledImage, from: scaledImage.extent) else {
            return nil
        }

        return UIImage(cgImage: cgImage)
    }
}

struct CameraGridOverlay: View {
    var body: some View {
        GeometryReader { proxy in
            Path { path in
                let width = proxy.size.width
                let height = proxy.size.height

                for ratio in [1.0 / 3.0, 2.0 / 3.0] {
                    let x = width * ratio
                    path.move(to: CGPoint(x: x, y: 0))
                    path.addLine(to: CGPoint(x: x, y: height))

                    let y = height * ratio
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addLine(to: CGPoint(x: width, y: y))
                }
            }
            .stroke(Color.white.opacity(0.42), lineWidth: 0.75)
        }
    }
}

#Preview {
    TakePhoto(
        selectedIndex: .constant(0),
        resetID: .constant(UUID()),
        sessionId: .constant(""),
        sessionHasEnded: .constant(false),
        selectedGuides: [],
        roleGuidanceUpdate: nil
    )
}

private struct PhotographerPresence: Decodable {
    let type: String
    let joined: Bool
    let streaming: Bool
}
