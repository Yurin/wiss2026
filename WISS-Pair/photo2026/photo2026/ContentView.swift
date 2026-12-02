import SwiftUI
import AVFoundation

struct ContentView: View {
    @State private var selectedIndex = TabbarItem.home.rawValue
    @State private var takePhotoResetID = UUID()
    @State private var pendingSelectedGuides: [GuideItem] = []
    @State private var sessionId: String = UUID().uuidString
    @State private var sessionHasEnded = false
    @State private var photoDeliveryStatus = ""
    @State private var photoRefreshRequest: Int = 0
    @State private var sessionSocketTask: URLSessionWebSocketTask?
    @State private var shouldReconnectSessionSocket = false
    @State private var adviceSoundPlayer: AVAudioPlayer?
    @State private var lastSoundAnalysisID: String?
    @State private var roleGuidanceUpdate: RoleGuidanceUpdate?
    @State private var latestRoleGuidanceCaptureSequence: Int?
    @State private var latestRoleGuidanceCaptureTimestamp: Int64?

    var body: some View {
        ZStack(alignment: .bottom) {
            AppStyle.background.ignoresSafeArea()

            selectedScreen

            HStack(spacing: 0) {
                ForEach(TabbarItem.allCases, id: \.self) { item in
                    Button {
                        selectedIndex = item.rawValue
                    } label: {
                        tabItemView(
                            tabbarItem: item,
                            isActive: selectedIndex == item.rawValue
                        )
                    }
                }
            }
            .padding(5)
            .frame(height: 62)
            .background(AppStyle.surface)
            .clipShape(Capsule())
            .overlay {
                Capsule().stroke(AppStyle.border, lineWidth: 1)
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 6)
        }
        .appScreen()
        .onAppear {
            shouldReconnectSessionSocket = true
            connectSessionSocket()
        }
        .onDisappear {
            disconnectSessionSocket()
        }
        .onChange(of: sessionId) { _, _ in
            photoDeliveryStatus = ""
            roleGuidanceUpdate = nil
            latestRoleGuidanceCaptureSequence = nil
            latestRoleGuidanceCaptureTimestamp = nil
            shouldReconnectSessionSocket = true
            connectSessionSocket()
            photoRefreshRequest += 1
        }


    }

    @ViewBuilder
    private var selectedScreen: some View {
        switch TabbarItem(rawValue: selectedIndex) ?? .home {
        case .home:
            HomeView(
                selectedIndex: $selectedIndex,
                resetID: $takePhotoResetID,
                pendingSelectedGuides: $pendingSelectedGuides
            )
        case .photo:
            TakePhoto(
                selectedIndex: $selectedIndex,
                resetID: $takePhotoResetID,
                sessionId: $sessionId,
                sessionHasEnded: $sessionHasEnded,
                selectedGuides: pendingSelectedGuides,
                roleGuidanceUpdate: roleGuidanceUpdate
            )
            .id(takePhotoResetID)
        case .guide:
            MakeGuide(sessionId: $sessionId)
        case .template:
            SceneTemplateView(
                selectedIndex: $selectedIndex,
                resetID: $takePhotoResetID,
                pendingSelectedGuides: $pendingSelectedGuides
            )
        case .showGuide:
            ShowGuide(
                selectedIndex: $selectedIndex,
                resetID: $takePhotoResetID,
                pendingSelectedGuides: $pendingSelectedGuides
            )
        case .receivedPhotos:
            ReceivedPhotosView(
                sessionId: $sessionId,
                refreshRequest: photoRefreshRequest,
                deliveryStatus: photoDeliveryStatus
            )
        }
    }

    func tabItemView(tabbarItem: TabbarItem, isActive: Bool) -> some View {
        VStack(spacing: 3) {
            Image(systemName: tabbarItem.iconName)
                .font(.system(size: 17, weight: .bold))
                .foregroundColor(isActive ? .black : AppStyle.secondaryText)

            Text(tabbarItem.title)
                .lineLimit(1)
                .font(.system(size: 9, weight: .bold))
                .foregroundColor(isActive ? .black : AppStyle.secondaryText)
        }
        .frame(maxWidth: .infinity)
        .frame(height: 50)
        .background(isActive ? AppStyle.accent : Color.clear)
        .clipShape(Capsule())
    }

    func connectSessionSocket(isReconnect: Bool = false) {
        disconnectSessionSocket(allowReconnect: true)

        guard !sessionId.isEmpty,
              var components = URLComponents(url: APIConfig.sessionWsBaseURL, resolvingAgainstBaseURL: false) else {
            return
        }

        components.queryItems = [
            URLQueryItem(name: "sessionId", value: sessionId)
        ]

        guard let url = components.url else { return }

        let task = URLSession.shared.webSocketTask(with: url)
        sessionSocketTask = task
        task.resume()
        print("\(isReconnect ? "Reconnecting" : "Connecting") session WebSocket: \(url.absoluteString)")
        // Receive the server greeting directly instead of gating reads on ping.
        receiveSessionSocketMessage(from: task)
    }

    func disconnectSessionSocket(allowReconnect: Bool = false) {
        shouldReconnectSessionSocket = allowReconnect
        let task = sessionSocketTask
        sessionSocketTask = nil
        task?.cancel(with: .goingAway, reason: nil)
    }

    func receiveSessionSocketMessage(from task: URLSessionWebSocketTask) {
        task.receive { result in
            switch result {
            case .failure(let error):
                print("session socket receive error: \(error)")
                DispatchQueue.main.async {
                    guard sessionSocketTask === task else { return }
                    sessionSocketTask = nil
                    roleGuidanceUpdate = nil
                    scheduleSessionSocketReconnect()
                }

            case .success(let message):
                handleSessionSocketMessage(message)
                DispatchQueue.main.async {
                    guard sessionSocketTask === task else { return }
                    receiveSessionSocketMessage(from: task)
                }
            }
        }
    }

    func handleSessionSocketMessage(_ message: URLSessionWebSocketTask.Message) {
        let data: Data
        switch message {
        case .string(let text):
            guard let messageData = text.data(using: .utf8) else { return }
            data = messageData
        case .data(let messageData):
            data = messageData
        @unknown default:
            return
        }

        let decoder = JSONDecoder()
        let payload: SessionSocketPayload
        do {
            payload = try decoder.decode(SessionSocketPayload.self, from: data)
        } catch {
            print("session socket JSON decode error: \(error)")
            return
        }

        DispatchQueue.main.async {
            guard payload.sessionId == nil || payload.sessionId == sessionId else { return }

            if payload.type == "session-ended" || payload.type == "photo-delivery" {
                sessionHasEnded = true
                photoDeliveryStatus = payload.deliveryStatus ?? "sending"
                selectedIndex = TabbarItem.receivedPhotos.rawValue
                photoRefreshRequest += 1
                return
            }
            if payload.type == "photos-updated" {
                photoDeliveryStatus = "complete"
                photoRefreshRequest += 1
                selectedIndex = TabbarItem.receivedPhotos.rawValue
                return
            }

            if payload.type == "analysisStarted",
               let update = try? decoder.decode(RoleGuidanceUpdate.self, from: data),
               shouldAcceptRoleGuidance(update) {
                roleGuidanceUpdate = nil
            }

            if payload.type == "roleGuidanceUpdated" {
                do {
                    let update = try decoder.decode(RoleGuidanceUpdate.self, from: data)
                    guard shouldAcceptRoleGuidance(update) else {
                        print("Ignored stale roleGuidanceUpdated: \(update.photoId ?? "unknown")")
                        return
                    }
                    roleGuidanceUpdate = update
                    if selectedIndex == TabbarItem.photo.rawValue,
                       let analysisID = update.analysisId,
                       lastSoundAnalysisID != analysisID,
                       update.alignmentError != nil {
                        lastSoundAnalysisID = analysisID
                        if let url = Bundle.main.url(forResource: "advice-ready", withExtension: "wav") {
                            adviceSoundPlayer = try? AVAudioPlayer(contentsOf: url)
                            adviceSoundPlayer?.play()
                        }
                    }
                    print("Received roleGuidanceUpdated: \(update.photoId ?? "unknown")")
                } catch {
                    print("roleGuidanceUpdated decode error: \(error)")
                }
            }
        }
    }

    func shouldAcceptRoleGuidance(_ update: RoleGuidanceUpdate) -> Bool {
        if let sequence = update.captureSequence {
            if let latestRoleGuidanceCaptureSequence,
               sequence < latestRoleGuidanceCaptureSequence {
                return false
            }
            latestRoleGuidanceCaptureSequence = sequence
            if let timestamp = update.captureTimestamp {
                latestRoleGuidanceCaptureTimestamp = max(
                    latestRoleGuidanceCaptureTimestamp ?? timestamp,
                    timestamp
                )
            }
            return true
        }
        if let timestamp = update.captureTimestamp {
            if let latestRoleGuidanceCaptureTimestamp,
               timestamp < latestRoleGuidanceCaptureTimestamp {
                return false
            }
            latestRoleGuidanceCaptureTimestamp = timestamp
        }
        return true
    }

    func scheduleSessionSocketReconnect() {
        guard shouldReconnectSessionSocket, !sessionId.isEmpty else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
            guard shouldReconnectSessionSocket,
                  !sessionId.isEmpty,
                  sessionSocketTask == nil else { return }
            connectSessionSocket(isReconnect: true)
        }
    }
}

private struct SessionSocketPayload: Decodable {
    let deliveryStatus: String?
    let type: String
    let sessionId: String?
}

enum TabbarItem: Int, CaseIterable {
    case home
    case photo
    case guide
    case template
    case showGuide
    case receivedPhotos

    static var allCases: [TabbarItem] {
        [.home, .photo, .guide, .showGuide, .receivedPhotos]
    }

    var title: String {
        switch self {
        case .home:
            return "Home"
        case .photo:
            return "写真"
        case .guide:
            return "ガイド作成"
        case .template:
            return "テンプレ"
        case .showGuide:
            return "ライブラリ"
        case .receivedPhotos:
            return "写真一覧"
        }
    }

    var iconName: String {
        switch self {
        case .home:
            return "house.fill"
        case .photo:
            return "camera.fill"
        case .guide:
            return "wand.and.stars"
        case .template:
            return "person.crop.rectangle"
        case .showGuide:
            return "square.grid.2x2.fill"
        case .receivedPhotos:
            return "photo.on.rectangle"
        }
    }
}

#Preview {
    ContentView()
}
