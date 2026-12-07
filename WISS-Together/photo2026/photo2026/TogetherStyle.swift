import SwiftUI

enum TogetherStyle {
    static let paper = Color(red: 0.94, green: 0.925, blue: 0.88)
    static let surface = Color(red: 0.98, green: 0.965, blue: 0.93)
    static let ink = Color(red: 0.08, green: 0.10, blue: 0.09)
    static let accent = Color(red: 0.58, green: 0.75, blue: 0.75)
    static let coral = Color(red: 0.94, green: 0.64, blue: 0.56)
}

struct TogetherButtonStyle: ButtonStyle {
    var prominent = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .fontWeight(.semibold)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .foregroundStyle(TogetherStyle.ink)
            .background(configuration.role == .destructive ? TogetherStyle.coral : (prominent ? TogetherStyle.accent : TogetherStyle.surface), in: RoundedRectangle(cornerRadius: 8))
            .overlay { RoundedRectangle(cornerRadius: 8).stroke(TogetherStyle.ink, lineWidth: 1) }
            .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.45)
    }
}
