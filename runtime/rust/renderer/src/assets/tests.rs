use super::*;
use crate::{render, render_with_assets};
use image::{Rgb, RgbImage, Rgba, RgbaImage};
use serde_json::{Value, json};
use std::fs::{self, File};

fn view(tag: i32, uri: &str, mode: &str) -> Value {
    json!({"tag":tag,"name":"RCTImageView","children":[],"props":{
        "source":[{"uri":uri,"scale":1}],"resizeMode":mode,"width":4,"height":4
    }})
}

fn tree<U: AsRef<str>>(uris: &[U]) -> Value {
    Value::Array(
        uris.iter()
            .enumerate()
            .map(|(i, uri)| view(i as i32, uri.as_ref(), "cover"))
            .collect(),
    )
}

type Pixmaps = Vec<Option<Arc<Pixmap>>>;
type Sizes = Vec<(i32, u32, u32)>;

fn commit(cache: &mut ImageCache, root: &Path, tree: &Value) -> (Pixmaps, Sizes) {
    let mut nodes = crate::Budget::default().parse(tree, 1).unwrap();
    let images = load(&mut nodes, Some(root), cache);
    (
        nodes.iter().map(|node| node.image.clone()).collect(),
        images,
    )
}

fn same(a: &Option<Arc<Pixmap>>, b: &Option<Arc<Pixmap>>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => Arc::ptr_eq(a, b),
        _ => false,
    }
}

#[test]
fn remote_images_without_assets_are_scoped_bounded_and_redecoded_after_pressure() {
    let uri = "unikit-image:0123456789abcdef0123456789abcdef";
    let mut bytes = Cursor::new(Vec::new());
    RgbImage::from_pixel(4, 4, Rgb([0, 255, 0]))
        .write_to(&mut bytes, ImageFormat::Png)
        .unwrap();
    let bytes = bytes.into_inner();
    let mut cache = ImageCache::default();
    assert_eq!(
        cache.store_remote("file:///assets/test", bytes.clone()),
        None
    );
    assert_eq!(cache.store_remote(uri, vec![1]), None);
    assert_eq!(cache.store_remote(uri, bytes.clone()), Some((4, 4)));
    assert_eq!(cache.store_remote(uri, bytes), None);
    let snapshot = tree(&[uri]);
    let mut nodes = crate::Budget::default().parse(&snapshot, 1).unwrap();
    assert_eq!(load(&mut nodes, None, &mut cache), [(0, 4, 4)]);
    cache.clear();
    assert_eq!(load(&mut nodes, None, &mut cache), [(0, 4, 4)]);
    assert_eq!(
        load(&mut nodes, None, &mut ImageCache::default()),
        [(0, 0, 0)]
    );
    cache.forget_remote(uri);
    assert_eq!(load(&mut nodes, None, &mut cache), [(0, 0, 0)]);
}

#[test]
fn png_crop_letterbox_stretch_and_alpha() {
    let root = tempfile::tempdir().unwrap();
    let image = RgbaImage::from_fn(8, 4, |x, _| match x {
        0..2 => Rgba([255, 0, 0, 255]),
        2..6 => Rgba([0, 255, 0, 128]),
        _ => Rgba([0, 0, 255, 255]),
    });
    image.save(root.path().join("test.png")).unwrap();
    let tree = |mode| json!([view(1, "file:///assets/test.png", mode)]);
    let plain = render(&tree("cover"), 6, 4).unwrap();
    assert_eq!(plain.images, [(1, 0, 0)]);
    assert_eq!(plain.pixels, [0xffffff; 24]);
    let draw = |mode| render_with_assets(&tree(mode), 6, 4, root.path()).unwrap();
    let cover = draw("cover");
    assert_eq!(cover.images, [(1, 8, 4)]);
    assert_eq!(
        &cover.pixels[..6],
        &[0x7fff7f, 0x7fff7f, 0x7fff7f, 0x7fff7f, 0xffffff, 0xffffff]
    );
    let contain = draw("contain");
    assert_eq!(&contain.pixels[..6], &[0xffffff; 6]);
    assert_eq!(contain.pixels[6], 0xff0000);
    assert_eq!(contain.pixels[9], 0x0000ff);
    assert_eq!(contain.pixels[18], 0xffffff);
    let stretch = draw("stretch");
    assert_eq!(stretch.pixels[0], 0xff0000);
    assert_eq!(stretch.pixels[21], 0x0000ff);
}

#[test]
fn nested_jpeg_and_image_count_limit() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("icons")).unwrap();
    RgbImage::from_pixel(3, 2, Rgb([255, 0, 0]))
        .save(root.path().join("icons/a@2x.jpg"))
        .unwrap();
    let tree = Value::Array(
        (0..=MAX_IMAGES)
            .map(|i| view(i as i32, "file:///assets/icons/a@2x.jpg", "cover"))
            .collect(),
    );
    let frame = render_with_assets(&tree, 4, 4, root.path()).unwrap();
    assert_eq!(frame.images.len(), MAX_IMAGES + 1);
    assert_eq!(frame.images[MAX_IMAGES - 1], (MAX_IMAGES as i32 - 1, 3, 2));
    assert_eq!(frame.images[MAX_IMAGES], (MAX_IMAGES as i32, 0, 0));
    assert!(frame.pixels[0] >> 16 > 245 && frame.pixels[0] & 255 < 10);
}

#[test]
fn only_a_single_local_source_without_credentials_can_be_loaded() {
    let root = tempfile::tempdir().unwrap();
    RgbImage::new(4, 2)
        .save(root.path().join("icon.png"))
        .unwrap();
    let uri = "file:///assets/icon.png";
    assert_eq!(asset_size(root.path(), uri), Some((4, 2)));
    assert_eq!(asset_size(root.path(), "file:///assets/../icon.png"), None);
    let mut cache = ImageCache::default();
    assert_eq!(cache.asset_size(root.path(), uri), Some((4, 2)));
    assert_eq!(cache.asset_size(root.path(), uri), Some((4, 2)));
    assert_eq!(
        cache.asset_size(root.path(), "file:///assets/../icon.png"),
        None
    );
    assert_eq!(cache.asset_size(Path::new("assets"), uri), None);
    assert_eq!(cache.entries.len(), 1);
    let mut node = view(2, uri, "cover");
    for source in [
        json!([{"uri":uri, "headers":{"X-Test":"value"}}]),
        json!([{"uri":uri, "method":"POST"}]),
        json!([{"uri":uri}, {"uri":uri}]),
    ] {
        node["props"]["source"] = source;
        let frame = render_with_assets(&json!([node]), 4, 4, root.path()).unwrap();
        assert_eq!(frame.images, [(2, 0, 0)]);
    }
}

#[cfg(unix)]
#[test]
fn rejects_escapes_links_special_files_and_bad_data() {
    use std::os::unix::fs::symlink;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("assets");
    fs::create_dir(&root).unwrap();
    let outside = tmp.path().join("outside.png");
    RgbImage::new(1, 1).save(&outside).unwrap();
    symlink(&outside, root.join("link.png")).unwrap();
    symlink(tmp.path(), root.join("dir")).unwrap();
    symlink(&root, tmp.path().join("alias")).unwrap();
    fs::write(root.join("bad.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    rustix::fs::mkfifoat(rustix::fs::CWD, root.join("pipe"), rustix::fs::Mode::RUSR).unwrap();
    let tree = Value::Array(
        [
            "file:///assets/../outside.png",
            "file:///assets/%2e%2e/outside.png",
            "file:///assets/link.png",
            "file:///assets/dir/outside.png",
            "file:///assets/pipe",
            "file:///assets/bad.png",
            "file:///assets/missing",
            "https://example.org/test.png",
            "data:image/png;base64,AA==",
            &format!("file://{}", outside.display()),
            &format!("file:///assets/{}", outside.display()),
        ]
        .iter()
        .enumerate()
        .map(|(i, uri)| view(i as i32, uri, "cover"))
        .collect(),
    );
    let frame = render_with_assets(&tree, 4, 4, &root).unwrap();
    assert_eq!(frame.images.len(), tree.as_array().unwrap().len());
    assert!(frame.images.iter().all(|&(_, w, h)| (w, h) == (0, 0)));
    assert!(render_with_assets(&tree, 4, 4, Path::new("assets")).is_err());
    assert!(open(&tmp.path().join("alias"), "bad.png").is_none());
}

#[test]
fn limits_input_bytes_and_decoded_dimensions_before_painting() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("image.png");
    let uri = "file:///assets/image.png";
    let mut budget = Budget {
        files: 8,
        bytes: MAX_BYTES,
        pixels: MAX_PIXELS,
    };
    let mut cache = ImageCache::default();
    RgbImage::new(MAX_SIDE + 1, 1).save(&path).unwrap();
    assert!(budget.decode(&mut cache, root.path(), uri).is_none());
    RgbImage::new(2, 2).save(&path).unwrap();
    let len = path.metadata().unwrap().len();
    budget.bytes = len - 1;
    assert!(budget.decode(&mut cache, root.path(), uri).is_none());
    budget.bytes = MAX_BYTES;
    budget.pixels = 3;
    assert!(budget.decode(&mut cache, root.path(), uri).is_none());
    budget.pixels = MAX_PIXELS;
    assert!(budget.decode(&mut cache, root.path(), uri).is_some());
    assert_eq!(cache.entries.len(), 1);
    budget.files = 0;
    assert!(budget.decode(&mut cache, root.path(), uri).is_none());
    budget.files = 8;
    budget.bytes = len - 1;
    assert!(budget.decode(&mut cache, root.path(), uri).is_none());
    budget.bytes = MAX_BYTES;
    budget.pixels = 3;
    assert!(budget.decode(&mut cache, root.path(), uri).is_none());
    budget.pixels = MAX_PIXELS;
    assert!(budget.decode(&mut cache, root.path(), uri).is_some());
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_len(MAX_BYTES + 1)
        .unwrap();
    budget.bytes = MAX_BYTES * 2;
    assert!(budget.decode(&mut cache, root.path(), uri).is_none());
}

#[test]
fn reuses_decoded_images_across_commits() {
    let root = tempfile::tempdir().unwrap();
    RgbImage::from_pixel(4, 2, Rgb([255, 0, 0]))
        .save(root.path().join("a.png"))
        .unwrap();
    RgbImage::from_pixel(2, 4, Rgb([0, 255, 0]))
        .save(root.path().join("b.png"))
        .unwrap();
    let tree = json!([
        view(1, "file:///assets/a.png", "cover"),
        view(2, "file:///assets/a.png", "contain"),
        view(3, "file:///assets/b.png", "cover")
    ]);
    let mut cache = ImageCache::default();
    let (first, images) = commit(&mut cache, root.path(), &tree);
    assert_eq!(images, [(1, 4, 2), (2, 4, 2), (3, 2, 4)]);
    assert_eq!(cache.entries.len(), 2);
    assert_eq!(cache.bytes, 4 * (2 * 4 + 4 * 2));
    assert!(same(&first[0], &first[1]));
    let (second, images) = commit(&mut cache, root.path(), &tree);
    assert_eq!(images, [(1, 4, 2), (2, 4, 2), (3, 2, 4)]);
    assert!(first.iter().zip(&second).all(|(a, b)| same(a, b)));
    assert_eq!(cache.entries.len(), 2);
    let (fresh, _) = commit(&mut ImageCache::default(), root.path(), &tree);
    assert!(!same(&first[0], &fresh[0]));
    assert!(!same(&first[2], &fresh[2]));
}

#[cfg(unix)]
#[test]
fn reloads_changed_files_and_never_serves_replaced_ones() {
    use std::os::unix::fs::symlink;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("assets");
    fs::create_dir(&root).unwrap();
    let path = root.join("icon.png");
    let outside = tmp.path().join("outside.png");
    RgbImage::new(9, 9).save(&outside).unwrap();
    RgbImage::new(4, 2).save(&path).unwrap();
    let uri = "file:///assets/icon.png";
    let tree = json!([view(1, uri, "cover")]);
    let mut cache = ImageCache::default();
    let (first, images) = commit(&mut cache, &root, &tree);
    assert_eq!(images, [(1, 4, 2)]);
    assert_eq!(cache.asset_size(&root, uri), Some((4, 2)));
    RgbImage::from_fn(64, 64, |x, y| Rgb([x as u8, y as u8, (x * y) as u8]))
        .save(&path)
        .unwrap();
    let (second, images) = commit(&mut cache, &root, &tree);
    assert_eq!(images, [(1, 64, 64)]);
    assert!(!same(&first[0], &second[0]));
    assert_eq!(cache.entries.len(), 1);
    assert_eq!(cache.bytes, 4 * 64 * 64);
    fs::remove_file(&path).unwrap();
    symlink(&outside, &path).unwrap();
    let (third, images) = commit(&mut cache, &root, &tree);
    assert_eq!(images, [(1, 0, 0)]);
    assert!(third[0].is_none());
    assert_eq!(cache.asset_size(&root, uri), None);
    fs::remove_file(&path).unwrap();
    RgbImage::new(4, 2).save(&path).unwrap();
    let (fourth, images) = commit(&mut cache, &root, &tree);
    assert_eq!(images, [(1, 4, 2)]);
    assert!(!same(&second[0], &fourth[0]));
    assert!(!same(&first[0], &fourth[0]));
    assert_eq!(cache.entries.len(), 1);
}

#[cfg(unix)]
#[test]
fn rejects_escapes_even_when_a_name_is_cached() {
    use std::os::unix::fs::symlink;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("assets");
    fs::create_dir_all(root.join("sub")).unwrap();
    RgbImage::new(4, 2).save(root.join("sub/icon.png")).unwrap();
    let outside = tmp.path().join("icon.png");
    RgbImage::new(9, 9).save(&outside).unwrap();
    symlink(&outside, root.join("link.png")).unwrap();
    symlink(&root, tmp.path().join("alias")).unwrap();
    let good = "file:///assets/sub/icon.png";
    let mut cache = ImageCache::default();
    let (first, images) = commit(&mut cache, &root, &json!([view(1, good, "cover")]));
    assert_eq!(images, [(1, 4, 2)]);
    let nested = format!("file:///assets/{}", outside.display());
    let sibling = format!("file://{}", outside.display());
    let bad = [
        "file:///assets/../icon.png",
        "file:///assets/%2e%2e/icon.png",
        "file:///assets/sub/../sub/icon.png",
        "file:///assets/sub/./icon.png",
        "file:///assets//sub/icon.png",
        "file:///assets/sub//icon.png",
        "file:///assets/sub/icon.png/",
        "file:///assets/sub/icon.png/.",
        "file:///assets/link.png",
        nested.as_str(),
        sibling.as_str(),
    ];
    let (none, images) = commit(&mut cache, &root, &tree(&bad));
    assert!(none.iter().all(Option::is_none));
    assert!(images.iter().all(|&(_, w, h)| (w, h) == (0, 0)));
    assert_eq!(cache.entries.len(), 1);
    let (again, images) = commit(&mut cache, &root, &json!([view(1, good, "cover")]));
    assert_eq!(images, [(1, 4, 2)]);
    assert!(same(&first[0], &again[0]));
    assert_eq!(cache.asset_size(Path::new("assets"), good), None);
    assert_eq!(
        cache.asset_size(&tmp.path().join("alias"), "sub/icon.png"),
        None
    );
}

#[test]
fn evicts_least_recently_used_entries_beyond_the_entry_limit() {
    let root = tempfile::tempdir().unwrap();
    let uris: Vec<String> = (0..=CACHE_ENTRIES)
        .map(|i| {
            RgbImage::from_pixel(1, 1, Rgb([i as u8, 0, 0]))
                .save(root.path().join(format!("{i}.png")))
                .unwrap();
            format!("file:///assets/{i}.png")
        })
        .collect();
    let mut cache = ImageCache::default();
    let load = |cache: &mut ImageCache, i: usize| {
        commit(cache, root.path(), &tree(&[uris[i].as_str()])).0[0].clone()
    };
    let first: Vec<_> = (0..CACHE_ENTRIES).map(|i| load(&mut cache, i)).collect();
    assert!(first.iter().all(Option::is_some));
    assert_eq!(cache.entries.len(), CACHE_ENTRIES);
    assert_eq!(cache.bytes, 4 * CACHE_ENTRIES as u64);
    assert!(same(&load(&mut cache, 0), &first[0]));
    let last = load(&mut cache, CACHE_ENTRIES);
    assert!(last.is_some());
    assert_eq!(cache.entries.len(), CACHE_ENTRIES);
    assert_eq!(cache.bytes, 4 * CACHE_ENTRIES as u64);
    assert!(same(&load(&mut cache, CACHE_ENTRIES), &last));
    assert!(same(&load(&mut cache, 0), &first[0]));
    assert!(same(&load(&mut cache, 2), &first[2]));
    assert!(!same(&load(&mut cache, 1), &first[1]));
    assert_eq!(cache.entries.len(), CACHE_ENTRIES);
    assert_eq!(cache.bytes, 4 * CACHE_ENTRIES as u64);
}

#[test]
fn evicts_least_recently_used_entries_beyond_the_byte_limit() {
    let root = tempfile::tempdir().unwrap();
    let uris: Vec<String> = (0..9)
        .map(|i| {
            RgbImage::from_pixel(1024, 1024, Rgb([i as u8, 0, 0]))
                .save(root.path().join(format!("{i}.png")))
                .unwrap();
            format!("file:///assets/{i}.png")
        })
        .collect();
    let mut cache = ImageCache::default();
    let load = |cache: &mut ImageCache, i: usize| {
        commit(cache, root.path(), &tree(&[uris[i].as_str()])).0[0].clone()
    };
    let first: Vec<_> = (0..8).map(|i| load(&mut cache, i)).collect();
    assert!(first.iter().all(Option::is_some));
    assert_eq!(cache.entries.len(), 8);
    assert_eq!(cache.bytes, CACHE_BYTES);
    let last = load(&mut cache, 8);
    assert!(last.is_some());
    assert_eq!(cache.entries.len(), 8);
    assert_eq!(cache.bytes, CACHE_BYTES);
    assert!(same(&load(&mut cache, 1), &first[1]));
    assert!(same(&load(&mut cache, 8), &last));
    assert!(!same(&load(&mut cache, 0), &first[0]));
    assert!(!same(&load(&mut cache, 2), &first[2]));
    assert_eq!(cache.entries.len(), 8);
    assert!(cache.bytes <= CACHE_BYTES);
}

#[test]
fn scopes_entries_by_root() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    RgbImage::new(4, 2).save(a.path().join("icon.png")).unwrap();
    RgbImage::new(2, 4).save(b.path().join("icon.png")).unwrap();
    let tree = json!([view(1, "file:///assets/icon.png", "cover")]);
    let mut cache = ImageCache::default();
    let (first, images) = commit(&mut cache, a.path(), &tree);
    assert_eq!(images, [(1, 4, 2)]);
    let (second, images) = commit(&mut cache, b.path(), &tree);
    assert_eq!(images, [(1, 2, 4)]);
    assert_eq!(cache.entries.len(), 2);
    assert!(!same(&first[0], &second[0]));
    let (again, images) = commit(&mut cache, a.path(), &tree);
    assert_eq!(images, [(1, 4, 2)]);
    assert!(same(&first[0], &again[0]));
}

#[test]
fn clear_drops_every_entry() {
    let root = tempfile::tempdir().unwrap();
    RgbImage::new(4, 2)
        .save(root.path().join("icon.png"))
        .unwrap();
    let tree = json!([view(1, "file:///assets/icon.png", "cover")]);
    let mut cache = ImageCache::default();
    let (first, _) = commit(&mut cache, root.path(), &tree);
    assert_eq!(cache.bytes, 4 * 2 * 4);
    cache.clear();
    assert!(cache.entries.is_empty());
    assert_eq!(cache.bytes, 0);
    let (second, images) = commit(&mut cache, root.path(), &tree);
    assert_eq!(images, [(1, 4, 2)]);
    assert!(!same(&first[0], &second[0]));
}
