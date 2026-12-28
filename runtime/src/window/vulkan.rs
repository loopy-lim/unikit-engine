use std::{error::Error, ffi::CStr, os::raw::c_void};

use ash::vk::{self, Handle};
use skia_safe::{
    AlphaType, Canvas, ColorType, ImageInfo, Surface,
    gpu::{self, vk::GetProcOf},
};

struct Ganesh {
    context: gpu::DirectContext,
    surface: Option<Surface>,
}

impl Ganesh {
    fn render(
        &mut self,
        target: &mut Surface,
        damage: skia_safe::IRect,
        paint: impl FnOnce(&Canvas),
    ) -> Result<(), Box<dyn Error>> {
        let size = (target.width(), target.height());
        let kept = self
            .surface
            .take()
            .filter(|surface| (surface.width(), surface.height()) == size);
        let mut surface = match kept {
            Some(surface) => surface,
            None => offscreen(&mut self.context, size)?,
        };
        let result = self.draw(&mut surface, target, damage, paint);
        self.surface = result.is_ok().then_some(surface);
        result
    }

    fn draw(
        &mut self,
        surface: &mut Surface,
        target: &mut Surface,
        damage: skia_safe::IRect,
        paint: impl FnOnce(&Canvas),
    ) -> Result<(), Box<dyn Error>> {
        paint(surface.canvas());
        self.context
            .flush_and_submit_surface(surface, gpu::SyncCpu::No)
            .map_err(|e| format!("Vulkan flush: {e}"))?;
        let pixels = target
            .peek_pixels()
            .and_then(|p| p.extract_subset(damage))
            .ok_or("Invalid renderer target region")?;
        if !surface.read_pixels_to_pixmap(&pixels, (damage.left, damage.top)) {
            if self.context.is_device_lost() {
                return Err("Vulkan device lost".into());
            }
            return Err("Vulkan readback failed".into());
        }
        Ok(())
    }
}

impl Drop for Ganesh {
    fn drop(&mut self) {
        self.surface = None;
        self.context.release_resources_and_abandon();
    }
}

fn offscreen(
    context: &mut gpu::DirectContext,
    size: (i32, i32),
) -> Result<Surface, Box<dyn Error>> {
    let info = ImageInfo::new(size, ColorType::BGRA8888, AlphaType::Premul, None);
    gpu::surfaces::render_target(
        context,
        gpu::Budgeted::Yes,
        &info,
        None,
        Some(gpu::SurfaceOrigin::TopLeft),
        None,
        None,
        None,
    )
    .ok_or_else(|| format!("No Vulkan render target for {}x{}", size.0, size.1).into())
}

pub(super) struct Vulkan {
    ganesh: Option<Ganesh>,
    device: ash::Device,
    instance: ash::Instance,
    loader: Option<ash::Entry>,
}

impl Vulkan {
    pub(super) fn new() -> Result<Self, Box<dyn Error>> {
        let mdwe = unsafe { libc::prctl(libc::PR_GET_MDWE, 0usize, 0usize, 0usize, 0usize) };
        if mdwe >= 0 && mdwe as u32 & libc::PR_MDWE_REFUSE_EXEC_GAIN != 0 {
            return Err("process policy denies executable shader memory".into());
        }
        if std::env::var("FB_METRO_ENTRY").as_deref() != Ok("1") {
            return Err("AOT requires a shader backend without JIT".into());
        }
        // SAFETY: Loads the platform Vulkan loader, which `entry` keeps open for the lifetime of
        // every handle created from it.
        let entry = unsafe { ash::Entry::load() }.map_err(|e| format!("Vulkan loader: {e}"))?;
        let application = vk::ApplicationInfo::default().api_version(vk::API_VERSION_1_1);
        let create = vk::InstanceCreateInfo::default().application_info(&application);
        // SAFETY: No layer or extension is requested, so only the two initialized create structs
        // are consumed.
        let instance = unsafe { entry.create_instance(&create, None) }
            .map_err(|e| format!("Vulkan instance: {e}"))?;
        let (physical, properties, family) = pick(&instance).inspect_err(|_| {
            // SAFETY: The instance is the only Vulkan object so far.
            unsafe { instance.destroy_instance(None) }
        })?;
        let priorities = [1.0f32];
        let queues = [vk::DeviceQueueCreateInfo::default()
            .queue_family_index(family)
            .queue_priorities(&priorities)];
        let create = vk::DeviceCreateInfo::default().queue_create_infos(&queues);
        // SAFETY: `family` was reported for `physical` and one priority per queue is supplied.
        let device = unsafe { instance.create_device(physical, &create, None) }
            .map_err(|e| format!("Vulkan device: {e}"))
            .inspect_err(|_| {
                // SAFETY: No device was created, so the instance is still the only object.
                unsafe { instance.destroy_instance(None) }
            })?;
        // SAFETY: The device owns queue 0 of `family`.
        let queue = unsafe { device.get_device_queue(family, 0) };
        let get_proc = |of: GetProcOf| -> gpu::vk::GetProcResult {
            // SAFETY: Skia passes a NUL-terminated entry point name together with the instance
            // or device it belongs to, and both outlive this lookup.
            unsafe {
                match of {
                    GetProcOf::Instance(handle, name) => {
                        entry.get_instance_proc_addr(vk::Instance::from_raw(handle as u64), name)
                    }
                    GetProcOf::Device(handle, name) => {
                        instance.get_device_proc_addr(vk::Device::from_raw(handle as u64), name)
                    }
                }
                .map_or(std::ptr::null(), |function| function as *const c_void)
            }
        };
        // SAFETY: The instance, physical device, device and queue are owned by the returned
        // `Vulkan` and stay alive until the Skia context built here has been released.
        let backend = unsafe {
            gpu::vk::BackendContext::new_builder(
                instance.handle().as_raw() as gpu::vk::Instance,
                physical.as_raw() as gpu::vk::PhysicalDevice,
                device.handle().as_raw() as gpu::vk::Device,
                (queue.as_raw() as gpu::vk::Queue, family as usize),
                &get_proc,
                Some(gpu::vk::Version::new(1, 1, 0)),
            )
            .build()
        };
        let context = gpu::direct_contexts::make_vulkan(&backend, None);
        drop(backend);
        let context = context
            .ok_or_else(|| "Skia rejected the Vulkan device".to_string())
            .inspect_err(|_| {
                // SAFETY: Skia failed to create a context, so nothing references the device.
                unsafe {
                    device.destroy_device(None);
                    instance.destroy_instance(None);
                }
            })?;
        // SAFETY: Vulkan terminates `device_name` with NUL inside the fixed-size array.
        let name = unsafe { CStr::from_ptr(properties.device_name.as_ptr()) };
        crate::diagnostics::line(format_args!("Vulkan: {}", name.to_string_lossy()));
        Ok(Self {
            ganesh: Some(Ganesh {
                context,
                surface: None,
            }),
            device,
            instance,
            loader: Some(entry),
        })
    }

    pub(super) fn render(
        &mut self,
        target: &mut Surface,
        damage: skia_safe::IRect,
        paint: impl FnOnce(&Canvas),
    ) -> Result<(), Box<dyn Error>> {
        self.ganesh
            .as_mut()
            .ok_or("Vulkan context is released")?
            .render(target, damage, paint)
    }
}

impl Drop for Vulkan {
    fn drop(&mut self) {
        // SAFETY: The device is alive, so the wait covers the work Skia submitted so far.
        let _ = unsafe { self.device.device_wait_idle() };
        self.ganesh = None;
        // SAFETY: Skia released every resource it created, leaving valid device and instance
        // handles that are destroyed here in reverse creation order.
        unsafe {
            self.device.destroy_device(None);
            self.instance.destroy_instance(None);
        }
        drop(self.loader.take());
    }
}

fn pick(
    instance: &ash::Instance,
) -> Result<(vk::PhysicalDevice, vk::PhysicalDeviceProperties, u32), Box<dyn Error>> {
    // SAFETY: Valid instance handle.
    let devices = unsafe { instance.enumerate_physical_devices() }
        .map_err(|e| format!("Vulkan devices: {e}"))?;
    let mut chosen: Option<(u8, vk::PhysicalDevice, vk::PhysicalDeviceProperties, u32)> = None;
    for physical in devices {
        // SAFETY: `physical` was enumerated from this instance.
        let (properties, families) = unsafe {
            (
                instance.get_physical_device_properties(physical),
                instance.get_physical_device_queue_family_properties(physical),
            )
        };
        let Some(family) = families
            .iter()
            .position(|family| family.queue_flags.contains(vk::QueueFlags::GRAPHICS))
        else {
            continue;
        };
        if properties.api_version < vk::API_VERSION_1_1 {
            continue;
        }
        let rank = match properties.device_type {
            vk::PhysicalDeviceType::DISCRETE_GPU => 0,
            vk::PhysicalDeviceType::INTEGRATED_GPU => 1,
            vk::PhysicalDeviceType::VIRTUAL_GPU => 2,
            vk::PhysicalDeviceType::CPU => 3,
            _ => 4,
        };
        if chosen.as_ref().is_some_and(|current| current.0 <= rank) {
            continue;
        }
        chosen = Some((rank, physical, properties, family as u32));
    }
    let (_, physical, properties, family) = chosen.ok_or("No Vulkan 1.1 graphics device")?;
    Ok((physical, properties, family))
}
