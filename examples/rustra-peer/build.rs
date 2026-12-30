#[path = "media/build.rs"]
mod media_build;

fn main() {
    media_build::build("media");
}
