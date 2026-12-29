import XCTest

final class FabricTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "__PROBE_IDENTIFIER__")

    func coordinate(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
    }

    func pixel(_ x: CGFloat, _ y: CGFloat, _ rgb: Int, file: StaticString = #filePath, line: UInt = #line) throws {
        let limit = Date().addingTimeInterval(15)
        var rgba = [UInt8](repeating: 0, count: 4)
        repeat {
            let screen = XCUIScreen.main.screenshot().image
            let scale = CGFloat(try XCTUnwrap(screen.cgImage).width) / app.frame.width
            let rect = CGRect(x: floor(x * scale), y: floor(y * scale), width: 1, height: 1)
            let sample = try XCTUnwrap(screen.cgImage?.cropping(to: rect))
            try rgba.withUnsafeMutableBytes { bytes in
                let context = try XCTUnwrap(CGContext(data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8,
                    bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                context.draw(sample, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            }
            if (0..<3).allSatisfy({ abs(Int(rgba[$0]) - ((rgb >> (16 - 8 * $0)) & 255)) <= 3 }) { return }
            Thread.sleep(forTimeInterval: 0.2)
        } while Date() < limit
        XCTFail("Pixel at \(x),\(y): \(rgba) expected \(String(rgb, radix: 16))", file: file, line: line)
    }

    func testFabric() throws {
        continueAfterFailure = false
        app.activate()
        try pixel(180, 90, 0x135795)
        try pixel(120, 190, 0xaaaaaa)
        try pixel(app.frame.width * 0.85, 190, 0x738419)
        coordinate(180, 90).tap()
        try pixel(180, 90, 0x561378)
        try pixel(180, 140, 0xb3899a)
        coordinate(180, 90).tap()
        try pixel(180, 90, 0x139753)
        try pixel(180, 140, 0x671234)
        try pixel(180, 330, 0x123456)
        coordinate(160, 540).press(forDuration: 0.1, thenDragTo: coordinate(160, 250))
        try pixel(180, 330, 0x654321)
        try pixel(180, 90, 0x139753)
        coordinate(120, 190).tap()
        app.typeText("123")
        try pixel(180, 90, 0x573195)
        app.terminate()
        app.launch()
        try pixel(180, 90, 0x573195)
        app.terminate()
    }
}
