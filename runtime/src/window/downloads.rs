use super::{Event, Scene};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Duration,
};
use winit::event_loop::EventLoopProxy;

struct Transfer {
    id: u64,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Transfer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Default)]
pub(super) struct Downloads {
    active: HashMap<Arc<str>, Transfer>,
    sizes: HashMap<Arc<str>, Vec<u64>>,
    next: u64,
    transport: Option<(reqwest::Client, tokio::runtime::Runtime)>,
}

impl Drop for Downloads {
    fn drop(&mut self) {
        self.reset();
        if let Some((client, runtime)) = self.transport.take() {
            drop(client);
            runtime.shutdown_timeout(Duration::from_secs(1));
        }
    }
}

impl Downloads {
    pub(super) fn reset(&mut self) {
        self.active.clear();
        self.sizes.clear();
    }

    pub(super) fn query(&mut self, token: u64, uri: Arc<str>) {
        self.sizes.entry(uri).or_default().push(token);
    }

    pub(super) fn reconcile(
        &mut self,
        scene: &mut Scene,
        proxy: &EventLoopProxy<Event>,
    ) -> Result<(), &'static str> {
        let wanted: HashSet<_> = scene
            .pending_images()
            .chain(self.sizes.keys())
            .cloned()
            .collect();
        self.active.retain(|uri, _| wanted.contains(uri));
        if wanted.is_empty() {
            return Ok(());
        }
        if self.transport.is_none() {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .worker_threads(2)
                .thread_name("image-loader")
                .build();
            let client = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(15))
                .pool_max_idle_per_host(2)
                .build();
            if let (Ok(client), Ok(runtime)) = (client, runtime) {
                self.transport = Some((client, runtime));
            }
        }
        let Some((client, runtime)) = &self.transport else {
            for uri in wanted {
                scene.finish_image(&uri, None, self.sizes.remove(&uri).unwrap_or_default())?;
            }
            return Ok(());
        };
        for uri in wanted {
            if self.active.len() >= 4 {
                break;
            }
            if self.active.contains_key(&uri) {
                continue;
            }
            self.next += 1;
            let id = self.next;
            let event = proxy.clone();
            let key = uri.clone();
            let client = client.clone();
            let task = runtime.spawn(async move {
                let pixels = crate::scene::remote::fetch(client, &key).await;
                let _ = event.send_event(Event::Downloaded(key, id, pixels));
            });
            self.active.insert(uri, Transfer { id, task });
        }
        Ok(())
    }

    pub(super) fn finish(
        &mut self,
        scene: &mut Scene,
        uri: &str,
        id: u64,
        pixels: Option<skia_safe::Image>,
    ) -> Result<(), &'static str> {
        if self.active.get(uri).is_some_and(|job| job.id == id) {
            self.active.remove(uri);
            scene.finish_image(uri, pixels, self.sizes.remove(uri).unwrap_or_default())?;
        }
        Ok(())
    }
}
