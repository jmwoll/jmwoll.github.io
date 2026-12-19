// Builds the compact "weights" for the procedural forest on the landing page.
//
// The source images are one aligned aerial shot of a forest in several seasons.
// Instead of shipping them, each season is split into
//   * a low-resolution colour map  (what colour each crown is in that season), and
//   * a high-resolution detail map (luminance ratio: leaves, shadows, snow sparkle),
// and the page rebuilds a season as  colour(upsampled) * detail.
// Detail maps are very similar across seasons, so the green seasons can share one.
//
// Usage:
//   swiftc -O tools/build_forest.swift -o /tmp/build_forest
//   /tmp/build_forest <source-dir> <out-dir> [--eval]
//
// macOS only (CoreGraphics + ImageIO); no third-party dependencies.

import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// ---- configuration -------------------------------------------------------

let W = 1600, H = 1200            // detail resolution
let F = 8                         // colour maps are W/F x H/F
let w = W / F, h = H / F
let detailQuality = 0.6           // JPEG quality for detail maps
let colourQuality = 0.85          // JPEG quality for the colour atlas
let logScale: Float = 32          // detail code = 128 + logScale * log2(ratio)

// Keyframes, in the order the year visits them. `detail` names the detail map
// each keyframe uses; keyframes that share a name share one averaged map.
struct Key { let name: String; let file: String; let detail: String }
let keys: [Key] = [
  Key(name: "winter",      file: "Generated Image December 19, 2026 - 10_29PM (3).jpg",  detail: "winter"),
  Key(name: "blossom",     file: "Generated Image December 19, 2026 - 10_29PM (8).jpg",  detail: "leaf"),
  Key(name: "fresh",       file: "Generated Image December 19, 2026 - 10_29PM (4).jpg",  detail: "leaf"),
  Key(name: "summer",      file: "Generated Image December 19, 2026 - 10_29PM (1).jpg",  detail: "leaf"),
  Key(name: "autumn",      file: "Generated Image December 19, 2026 - 10_29PM (2).jpg",  detail: "leaf"),
  Key(name: "lateautumn",  file: "Generated Image December 19, 2026 - 10_29PM (10).jpg", detail: "frost"),
]

// ---- image I/O -------------------------------------------------------------

let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

func load(_ path: String, _ width: Int, _ height: Int) -> [Float] {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fatalError("cannot read \(path)") }
  var buf = [UInt8](repeating: 0, count: width * height * 4)
  buf.withUnsafeMutableBytes { p in
    let ctx = CGContext(data: p.baseAddress, width: width, height: height, bitsPerComponent: 8,
                        bytesPerRow: width * 4, space: srgb,
                        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.interpolationQuality = .high
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: width, height: height))
  }
  var out = [Float](repeating: 0, count: width * height * 3)
  for i in 0..<(width * height) { for c in 0..<3 { out[i * 3 + c] = Float(buf[i * 4 + c]) / 255 } }
  return out
}

func save(_ path: String, bytes: [UInt8], width: Int, height: Int, gray: Bool, quality: Double?) {
  let comps = gray ? 1 : 3
  let space = gray ? CGColorSpaceCreateDeviceGray() : srgb
  let data = CFDataCreate(nil, bytes, bytes.count)!
  let provider = CGDataProvider(data: data)!
  let img = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 8 * comps,
                    bytesPerRow: width * comps, space: space,
                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
                    provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
  let type = quality == nil ? UTType.png : UTType.jpeg
  let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL,
                                             type.identifier as CFString, 1, nil)!
  var props: [CFString: Any] = [:]
  if let q = quality { props[kCGImageDestinationLossyCompressionQuality] = q }
  CGImageDestinationAddImage(dest, img, props as CFDictionary)
  guard CGImageDestinationFinalize(dest) else { fatalError("cannot write \(path)") }
}

func fileSize(_ path: String) -> Int {
  (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? Int) ?? 0
}

// ---- maths -----------------------------------------------------------------

@inline(__always) func lum(_ r: Float, _ g: Float, _ b: Float) -> Float { 0.299 * r + 0.587 * g + 0.114 * b }

// Box-average an RGB image down by F.
func downsample(_ img: [Float]) -> [Float] {
  var out = [Float](repeating: 0, count: w * h * 3)
  let inv = 1 / Float(F * F)
  for y in 0..<h { for x in 0..<w { for c in 0..<3 {
    var s: Float = 0
    for dy in 0..<F { for dx in 0..<F { s += img[((y * F + dy) * W + x * F + dx) * 3 + c] } }
    out[(y * w + x) * 3 + c] = s * inv
  } } }
  return out
}

// Bilinear upsample with texel-centre sampling and clamped edges, like the GPU.
func upsample(_ small: [Float]) -> [Float] {
  var out = [Float](repeating: 0, count: W * H * 3)
  for y in 0..<H {
    let fy = (Float(y) + 0.5) / Float(F) - 0.5
    let y0 = max(0, min(h - 1, Int(floor(fy)))), y1 = max(0, min(h - 1, Int(floor(fy)) + 1))
    let ty = fy - floor(fy)
    for x in 0..<W {
      let fx = (Float(x) + 0.5) / Float(F) - 0.5
      let x0 = max(0, min(w - 1, Int(floor(fx)))), x1 = max(0, min(w - 1, Int(floor(fx)) + 1))
      let tx = fx - floor(fx)
      for c in 0..<3 {
        let a = small[(y0 * w + x0) * 3 + c], b = small[(y0 * w + x1) * 3 + c]
        let d = small[(y1 * w + x0) * 3 + c], e = small[(y1 * w + x1) * 3 + c]
        out[(y * W + x) * 3 + c] = (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty
      }
    }
  }
  return out
}

// log2 of the luminance ratio between the full image and its low-pass colour.
func logDetail(_ full: [Float], _ up: [Float]) -> [Float] {
  var out = [Float](repeating: 0, count: W * H)
  for i in 0..<(W * H) {
    let a = lum(full[i * 3], full[i * 3 + 1], full[i * 3 + 2])
    let b = lum(up[i * 3], up[i * 3 + 1], up[i * 3 + 2])
    out[i] = log2(max(a, 1 / 255) / max(b, 1 / 255))
  }
  return out
}

func encodeDetail(_ ld: [Float]) -> (bytes: [UInt8], clipped: Double) {
  var clipped = 0
  let bytes = ld.map { v -> UInt8 in
    let c = (128 + logScale * v).rounded()
    if c < 0 || c > 255 { clipped += 1 }
    return UInt8(max(0, min(255, c)))
  }
  return (bytes, Double(clipped) / Double(ld.count))
}

func psnr(_ a: [Float], _ b: [Float]) -> Double {
  var s: Double = 0
  for i in 0..<a.count { let d = Double(a[i] - b[i]); s += d * d }
  return 10 * log10(1 / (s / Double(a.count)))
}

// ---- main ------------------------------------------------------------------

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: build_forest <source-dir> <out-dir> [--eval]"); exit(1) }
let srcDir = args[1], outDir = args[2], evaluate = args.contains("--eval")
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

var fulls: [[Float]] = [], smalls: [[Float]] = [], logDetails: [[Float]] = []
for k in keys {
  let full = load("\(srcDir)/\(k.file)", W, H)
  let small = downsample(full)
  fulls.append(full); smalls.append(small)
  logDetails.append(logDetail(full, upsample(small)))
  print("loaded \(k.name)")
}

// Colour atlas: keyframes side by side, one row.
var atlas = [UInt8](repeating: 0, count: w * keys.count * h * 3)
for (ki, small) in smalls.enumerated() {
  for y in 0..<h { for x in 0..<w { for c in 0..<3 {
    atlas[(y * w * keys.count + ki * w + x) * 3 + c] = UInt8(max(0, min(255, (small[(y * w + x) * 3 + c] * 255).rounded())))
  } } }
}
let atlasPath = "\(outDir)/colour.jpg"
save(atlasPath, bytes: atlas, width: w * keys.count, height: h, gray: false, quality: colourQuality)

// Detail maps: average log-detail over the keyframes that share a name.
var detailNames: [String] = []
for k in keys where !detailNames.contains(k.detail) { detailNames.append(k.detail) }
var total = fileSize(atlasPath)
for name in detailNames {
  let members = keys.indices.filter { keys[$0].detail == name }
  var avg = [Float](repeating: 0, count: W * H)
  for m in members { for i in 0..<avg.count { avg[i] += logDetails[m][i] } }
  for i in 0..<avg.count { avg[i] /= Float(members.count) }
  let (bytes, clipped) = encodeDetail(avg)
  let path = "\(outDir)/detail-\(name).jpg"
  save(path, bytes: bytes, width: W, height: H, gray: true, quality: detailQuality)
  total += fileSize(path)
  print(String(format: "detail-%@: %d KB, clipped %.3f%%", name, fileSize(path) / 1024, clipped * 100))
}
print("colour.jpg: \(fileSize(atlasPath) / 1024) KB")
print("total weights: \(total / 1024) KB")

// Manifest the page reads: keyframe order and which detail map each uses.
let manifest: [String: Any] = [
  "detailSize": [W, H], "colourSize": [w, h], "logScale": logScale,
  "keys": keys.map { ["name": $0.name, "detail": detailNames.firstIndex(of: $0.detail)!] },
  "details": detailNames.map { "detail-\($0).jpg" },
]
let json = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
try json.write(to: URL(fileURLWithPath: "\(outDir)/forest.json"))

// Optional: decode what was written and measure how well it rebuilds each keyframe.
if evaluate {
  let atlasBack = load(atlasPath, w * keys.count, h)
  for (ki, k) in keys.enumerated() {
    var small = [Float](repeating: 0, count: w * h * 3)
    for y in 0..<h { for x in 0..<w { for c in 0..<3 {
      small[(y * w + x) * 3 + c] = atlasBack[(y * w * keys.count + ki * w + x) * 3 + c]
    } } }
    let up = upsample(small)
    let det = load("\(outDir)/detail-\(k.detail).jpg", W, H)   // gray, loaded as RGB
    var rec = [Float](repeating: 0, count: W * H * 3)
    for i in 0..<(W * H) {
      let ratio = exp2((det[i * 3] * 255 - 128) / logScale)
      for c in 0..<3 { rec[i * 3 + c] = min(1, up[i * 3 + c] * ratio) }
    }
    print(String(format: "%-11@ PSNR %.2f dB (colour only %.2f dB)", k.name, psnr(rec, fulls[ki]), psnr(up, fulls[ki])))
    var out = [UInt8](repeating: 0, count: W * H * 3)
    for i in 0..<out.count { out[i] = UInt8((rec[i] * 255).rounded()) }
    save("\(outDir)/eval-\(k.name).png", bytes: out, width: W, height: H, gray: false, quality: nil)
  }
}
