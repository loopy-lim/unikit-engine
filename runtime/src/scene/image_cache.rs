use skia_safe::Image;
use std::{collections::VecDeque, sync::Arc};

pub(super) struct Raster {
    pub uri: Box<str>,
    pub pixels: Image,
    bytes: usize,
}

#[derive(Clone, Default)]
pub(super) struct Cache(Arc<VecDeque<Arc<Raster>>>);

impl Cache {
    pub(super) const BUDGET: usize = 32 * 1024 * 1024;

    pub(super) fn load(&mut self, uri: &str) -> Option<Arc<Raster>> {
        self.get(uri, Self::BUDGET, super::local_image)
    }

    pub(super) fn get(
        &mut self,
        uri: &str,
        budget: usize,
        decode: impl FnOnce(&str) -> Option<Image>,
    ) -> Option<Arc<Raster>> {
        if let Some(index) = self.0.iter().position(|r| &*r.uri == uri) {
            let entries = Arc::make_mut(&mut self.0);
            let hit = entries.remove(index)?;
            entries.push_front(hit.clone());
            return Some(hit);
        }
        let pixels = decode(uri)?;
        let bytes = pixels
            .peek_pixels()?
            .compute_byte_size()
            .checked_add(uri.len())?;
        let raster = Arc::new(Raster {
            uri: uri.into(),
            pixels,
            bytes,
        });
        if bytes <= budget {
            let entries = Arc::make_mut(&mut self.0);
            let mut used = bytes + entries.iter().map(|item| item.bytes).sum::<usize>();
            while used > budget || entries.len() >= 128 {
                used -= entries.pop_back()?.bytes;
            }
            entries.push_front(raster.clone());
        }
        Some(raster)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draw(_: &str) -> Option<Image> {
        Some(skia_safe::surfaces::raster_n32_premul((4, 4))?.image_snapshot())
    }

    #[test]
    fn shared_rasters_survive_eviction_and_failed_transactions() {
        let mut cache = Cache::default();
        let a = cache.get("a", 130, draw).unwrap();
        let b = cache.get("b", 130, draw).unwrap();
        let snapshot = cache.clone();
        assert!(Arc::ptr_eq(&a, &cache.get("a", 130, |_| panic!()).unwrap()));
        assert!(cache.get("invalid", 130, |_| None).is_none());
        cache.get("c", 130, draw).unwrap();
        assert_eq!(cache.0.len(), 2);
        assert_eq!(&*cache.0[1].uri, "a");
        assert!(Arc::ptr_eq(&b, &snapshot.0[0]));
        assert!(!Arc::ptr_eq(&b, &cache.get("b", 130, draw).unwrap()));
        assert_eq!(b.pixels.width(), 4);
    }

    #[test]
    fn oversized_entries_render_but_do_not_displace_the_cache() {
        let mut cache = Cache::default();
        cache.get("a", 65, draw).unwrap();
        assert!(cache.get("ab", 65, draw).is_some());
        assert_eq!(cache.0.len(), 1);
        assert_eq!(&*cache.0[0].uri, "a");
        for i in 0..140 {
            cache.get(&i.to_string(), Cache::BUDGET, draw).unwrap();
        }
        assert_eq!(cache.0.len(), 128);
    }
}
