import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("FAIL: \(message)\n".utf8))
    exit(1)
}

guard retained_scroll_smoke() else { fail("Retained scroll viewport") }
print("PASS: iOS retained scroll, clipping and hit targets")

let width = 390
let height = 844

func render(_ json: String) -> (pixels: [UInt32], hit: Int32) {
    var pixels = [UInt32](repeating: .max, count: width * height)
    var hit: Int32 = -1
    guard !json.utf8.contains(0), render_smoke(json, UInt32(width), UInt32(height), &pixels, &hit) else {
        fail("Rust renderer rejected input")
    }
    guard pixels.allSatisfy({ $0 <= 0xffffff }) else { fail("Incomplete RGB frame") }
    return (pixels, hit)
}

let fixture = render("""
    [{"tag":2,"name":"RCTView","props":{"flex":1,"padding":10,"backgroundColor":-65536},"children":[
        {"tag":4,"name":"RCTView","props":{"width":32,"height":32,"backgroundColor":-16776961,"onClick":true},"children":[]}
    ]}]
    """)
guard fixture.pixels[0] == 0xff0000, fixture.pixels[16 * width + 16] == 0x0000ff,
      fixture.pixels[16 * width + 42] == 0xff0000, fixture.hit == 4 else {
    fail("Expected a blue child at (16,16), red background and hit tag 4")
}

let text = render("""
    [{"tag":4,"name":"RCTText","props":{"color":-16777216},"children":[
        {"tag":6,"name":"RCTRawText","props":{"text":"Rust"},"children":[]}
    ]}]
    """)
guard text.pixels.contains(where: { $0 != 0xffffff }) else { fail("System text was not drawn") }

if CommandLine.arguments.count == 2 {
    let path = CommandLine.arguments[1]
    guard let json = try? String(contentsOfFile: path, encoding: .utf8) else { fail("Cannot read \(path)") }
    let frame = render(json)
    let painted = frame.pixels.count(where: { $0 != 0xffffff })
    guard painted > 0 else { fail("Supplied commit painted only white pixels") }
    print("Fabric commit: \(painted) non-white pixels, hit(16,16)=\(frame.hit)")
}
print("PASS: iOS simulator Rust renderer pixels and hit test")
