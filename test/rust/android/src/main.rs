#[path = "../../scroll_smoke.rs"]
mod scroll_smoke;

use serde_json::json;
use unikit_renderer::render;

fn main() -> Result<(), String> {
    let tree = json!([{
        "tag": 2, "name": "RCTView",
        "props": {"width": 32, "height": 16, "backgroundColor": 0xff123456u32, "onClick": true},
        "children": []
    }]);
    let frame = render(&tree, 64, 32)?;
    assert_eq!(frame.pixels.len(), 64 * 32);
    for (i, pixel) in frame.pixels.iter().enumerate() {
        let inside = i % 64 < 32 && i / 64 < 16;
        let expected = if inside { 0x123456 } else { 0xffffff };
        assert_eq!(*pixel, expected, "pixel {i}");
    }
    assert_eq!(frame.hit(31., 15.), Some(2));
    assert_eq!(frame.hit(32., 15.), None);
    assert_eq!(frame.hit(31., 16.), None);
    println!("PASS Android renderer: 2048 pixels, 3 hit tests");

    let text = json!([{
        "tag": 4, "name": "RCTText", "props": {"color": 0xff000000u32},
        "children": [{"tag": 6, "name": "RCTRawText", "props": {"text": "Rust"}, "children": []}]
    }]);
    let frame = render(&text, 64, 32)?;
    assert!(frame.pixels.iter().any(|&pixel| pixel != 0xffffff));
    println!("PASS Android system text: visible ink");
    scroll_smoke::verify()?;
    println!("PASS Android retained scroll, clipping and hit targets");
    if let Some(path) = std::env::args_os().nth(1) {
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        let commit = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        let frame = render(&commit, 390, 844)?;
        let painted = frame
            .pixels
            .iter()
            .filter(|&&pixel| pixel != 0xffffff)
            .count();
        assert!(painted > 0);
        println!("PASS Android Fabric commit: {painted} non-white pixels");
    }
    Ok(())
}
