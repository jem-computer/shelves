import Foundation
import PDFKit
import NaturalLanguage

// Run separately from the UI so malformed documents cannot terminate the app.
struct Heading: Encodable {
    let part: Int
    let title: String
}

func outline(_ url: URL) -> [Heading] {
    guard let pdf = PDFDocument(url: url), let root = pdf.outlineRoot else { return [] }
    var headings = [Heading]()
    var visited = 0
    func visit(_ item: PDFOutline, depth: Int) {
        guard depth < 16 else { return }
        for i in 0..<item.numberOfChildren {
            visited += 1
            if visited > 5000 { return }
            guard let child = item.child(at: i) else { continue }
            let label = child.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !label.isEmpty, let page = child.destination?.page {
                let index = pdf.index(for: page)
                if index < pdf.pageCount { headings.append(Heading(part: index + 1, title: String(label.prefix(180)))) }
            }
            visit(child, depth: depth + 1)
        }
    }
    visit(root, depth: 0)
    return headings
}

let encoder = JSONEncoder()
switch CommandLine.arguments.dropFirst().first {
case "outline" where CommandLine.arguments.count == 3:
    let headings = outline(URL(fileURLWithPath: CommandLine.arguments[2]))
    FileHandle.standardOutput.write(try encoder.encode(headings))
case "embed":
    guard let model = NLEmbedding.sentenceEmbedding(for: .english) else { exit(2) }
    let input = try JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile())
    let vectors = input.map { text -> String in
        guard let v = model.vector(for: text) else { return "" }
        let norm = max(1e-12, sqrt(v.reduce(0.0) { $0 + $1 * $1 }))
        return v.map { Float($0 / norm) }.withUnsafeBytes { Data($0).base64EncodedString() }
    }
    FileHandle.standardOutput.write(try encoder.encode(vectors))
default: exit(1)
}
