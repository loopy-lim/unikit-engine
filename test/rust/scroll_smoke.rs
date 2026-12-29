use serde_json::json;
use unikit_renderer::Renderer;

pub fn verify() -> Result<(), String> {
    let tree = json!([{"tag":2,"name":"RCTScrollView","props":{"height":20},"children":[
        {"tag":4,"name":"RCTScrollContentView","props":{},"children":[
            {"tag":6,"name":"RCTView","props":{"height":20,"backgroundColor":-65536,"onClick":true},"children":[]},
            {"tag":8,"name":"RCTView","props":{"height":20,"backgroundColor":-16776961,"onClick":true},"children":[]}
        ]}
    ]}]);
    let mut renderer = Renderer::default();
    let first = renderer.commit(&tree, 48, 48, None)?;
    if first.pixels[0] != 0xff0000 || first.hit(1., 1.) != Some(6) || first.hit(1., 21.).is_some() {
        return Err("Initial scroll viewport is not clipped".into());
    }
    if !renderer.scroll_to(2, None)? || renderer.frame().pixels[0] != 0xff {
        return Err("Scroll command did not move the second row into view".into());
    }
    let next = renderer.commit(&tree, 48, 48, None)?;
    if next.damage.is_some() || next.hit(1., 1.) != Some(8) || next.pixels[48 * 21] != 0xffffff {
        return Err("Scroll viewport did not survive the next commit".into());
    }
    Ok(())
}
