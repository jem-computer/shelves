import CoreGraphics
import Foundation
import ImageIO
import Vision

struct Reading: Encodable {
  let part: Int
  let text: String
  let confidence: Double?
}

func raster(_ page: CGPDFPage, compact: Bool) -> CGImage? {
  let rect = page.getBoxRect(.cropBox)
  let edge = max(rect.width, rect.height)
  guard edge.isFinite, edge > 0 else { return nil }
  let scale = (compact ? 1280 : 1800) / edge
  let rotated = page.rotationAngle % 180 != 0
  let w = max(1, Int((rotated ? rect.height : rect.width) * scale))
  let h = max(1, Int((rotated ? rect.width : rect.height) * scale))
  guard
    let ctx = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return nil }
  let bounds = CGRect(x: 0, y: 0, width: w, height: h)
  ctx.setFillColor(gray: 1, alpha: 1)
  ctx.fill(bounds)
  ctx.concatenate(
    page.getDrawingTransform(.cropBox, rect: bounds, rotate: 0, preserveAspectRatio: true))
  ctx.drawPDFPage(page)
  return ctx.makeImage()
}

func recognize(_ image: CGImage, part: Int) throws -> Reading {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  request.recognitionLanguages = ["en-US"]
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first }.filter {
    $0.confidence >= 0.35
  }
  let text = lines.map(\.string).joined(separator: "\n")
  let confidence =
    lines.isEmpty ? nil : lines.reduce(0.0) { $0 + Double($1.confidence) } / Double(lines.count)
  return Reading(part: part, text: text, confidence: confidence)
}

func loadImage(_ url: URL) -> CGImage? {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
  return CGImageSourceCreateThumbnailAtIndex(
    source, 0,
    [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: 2000,
      kCGImageSourceCreateThumbnailWithTransform: true,
    ] as CFDictionary)
}

func section(_ folder: URL, part: Int) throws -> Reading {
  var lines = [String]()
  var scores = [Double]()
  for i in 0..<16 {
    let file = folder.appendingPathComponent("\(part)-\(i)")
    if !FileManager.default.fileExists(atPath: file.path) { break }
    let reading = try autoreleasepool {
      guard let image = loadImage(file) else { exit(4) }
      return try recognize(image, part: part)
    }
    if let score = reading.confidence {
      lines.append(reading.text)
      scores.append(score)
    }
  }
  return Reading(
    part: part, text: lines.joined(separator: "\n\n"),
    confidence: scores.isEmpty ? nil : scores.reduce(0, +) / Double(scores.count))
}

let args = CommandLine.arguments
guard args.count >= 4 else { exit(2) }
let url = URL(fileURLWithPath: args[2])
let pdf = args[1] == "images" ? nil : CGPDFDocument(url as CFURL)
let encoder = JSONEncoder()
do {
  for arg in args.dropFirst(3) {
    guard let part = Int(arg), part > 0 else { exit(3) }
    try autoreleasepool {
      let result: Reading
      if args[1] == "images" {
        result = try section(url, part: part)
      } else {
        guard let page = pdf?.page(at: part),
          let image = raster(page, compact: args[1] == "compact")
        else { exit(4) }
        result = try recognize(image, part: part)
      }
      FileHandle.standardOutput.write(try encoder.encode(result))
      FileHandle.standardOutput.write(Data([10]))
    }
  }
} catch { exit(5) }
