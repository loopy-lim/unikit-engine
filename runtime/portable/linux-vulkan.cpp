#ifndef SK_USE_INTERNAL_VULKAN_HEADERS
#define SK_USE_INTERNAL_VULKAN_HEADERS
#endif
#include "host.h"
#include <dlfcn.h>
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>
#include <include/core/SkImageInfo.h>
#include <include/core/SkSurface.h>
#include <include/gpu/ganesh/GrBackendSurface.h>
#include <include/gpu/ganesh/GrDirectContext.h>
#include <include/gpu/ganesh/GrTypes.h>
#include <include/gpu/ganesh/SkSurfaceGanesh.h>
#include <include/gpu/ganesh/vk/GrVkBackendSemaphore.h>
#include <include/gpu/ganesh/vk/GrVkBackendSurface.h>
#include <include/gpu/ganesh/vk/GrVkDirectContext.h>
#include <include/gpu/ganesh/vk/GrVkTypes.h>
#include <include/gpu/vk/VulkanBackendContext.h>
#include <include/gpu/vk/VulkanExtensions.h>
#include <include/gpu/vk/VulkanMutableTextureState.h>
#include <include/gpu/vk/VulkanTypes.h>

namespace skgpu {
enum class ThreadSafe : bool;
namespace VulkanMemoryAllocators {
sk_sp<VulkanMemoryAllocator> Make(const VulkanBackendContext &, ThreadSafe);
}
}

namespace {
constexpr const char *kXlibSurfaceExtension = "VK_KHR_xlib_surface";
constexpr const char *kXcbSurfaceExtension = "VK_KHR_xcb_surface";
constexpr const char *kWaylandSurfaceExtension = "VK_KHR_wayland_surface";

struct XlibSurfaceCreateInfo {
  VkStructureType sType;
  const void *pNext;
  VkFlags flags;
  void *dpy;
  unsigned long window;
};

struct XcbSurfaceCreateInfo {
  VkStructureType sType;
  const void *pNext;
  VkFlags flags;
  void *connection;
  uint32_t window;
};

struct WaylandSurfaceCreateInfo {
  VkStructureType sType;
  const void *pNext;
  VkFlags flags;
  void *display;
  void *surface;
};

using CreateXlibSurfaceProc = VkResult(VKAPI_PTR *)(VkInstance, const XlibSurfaceCreateInfo *,
                                                     const VkAllocationCallbacks *, VkSurfaceKHR *);
using CreateXcbSurfaceProc = VkResult(VKAPI_PTR *)(VkInstance, const XcbSurfaceCreateInfo *,
                                                    const VkAllocationCallbacks *, VkSurfaceKHR *);
using CreateWaylandSurfaceProc = VkResult(VKAPI_PTR *)(VkInstance, const WaylandSurfaceCreateInfo *,
                                                        const VkAllocationCallbacks *, VkSurfaceKHR *);

static_assert(sizeof(XlibSurfaceCreateInfo) == 40);
static_assert(sizeof(XcbSurfaceCreateInfo) == 40);
static_assert(sizeof(WaylandSurfaceCreateInfo) == 40);
}

struct SkiaVulkan {
  void *library = nullptr;
  PFN_vkGetInstanceProcAddr getInstanceProcAddr = nullptr;
  PFN_vkGetDeviceProcAddr getDeviceProcAddr = nullptr;
  PFN_vkCreateInstance createInstance = nullptr;
  PFN_vkDestroyInstance destroyInstance = nullptr;
  PFN_vkEnumeratePhysicalDevices enumeratePhysicalDevices = nullptr;
  PFN_vkGetPhysicalDeviceProperties getPhysicalDeviceProperties = nullptr;
  PFN_vkGetPhysicalDeviceQueueFamilyProperties getPhysicalDeviceQueueFamilyProperties = nullptr;
  PFN_vkCreateDevice createDevice = nullptr;
  PFN_vkDestroyDevice destroyDevice = nullptr;
  PFN_vkGetDeviceQueue getDeviceQueue = nullptr;
  PFN_vkDeviceWaitIdle deviceWaitIdle = nullptr;
  PFN_vkEnumerateInstanceExtensionProperties enumerateInstanceExtensionProperties = nullptr;
  PFN_vkEnumerateDeviceExtensionProperties enumerateDeviceExtensionProperties = nullptr;
  PFN_vkDestroySurfaceKHR destroySurface = nullptr;
  PFN_vkGetPhysicalDeviceSurfaceSupportKHR getSurfaceSupport = nullptr;
  PFN_vkGetPhysicalDeviceSurfaceCapabilitiesKHR getSurfaceCapabilities = nullptr;
  PFN_vkGetPhysicalDeviceSurfaceFormatsKHR getSurfaceFormats = nullptr;
  PFN_vkGetPhysicalDeviceSurfacePresentModesKHR getSurfacePresentModes = nullptr;
  PFN_vkCreateSwapchainKHR createSwapchainProc = nullptr;
  PFN_vkDestroySwapchainKHR destroySwapchainProc = nullptr;
  PFN_vkGetSwapchainImagesKHR getSwapchainImagesProc = nullptr;
  PFN_vkAcquireNextImageKHR acquireNextImage = nullptr;
  PFN_vkQueuePresentKHR queuePresent = nullptr;
  PFN_vkQueueSubmit queueSubmit = nullptr;
  PFN_vkQueueWaitIdle queueWaitIdle = nullptr;
  PFN_vkCreateSemaphore createSemaphore = nullptr;
  PFN_vkDestroySemaphore destroySemaphore = nullptr;
  PFN_vkCreateFence createFence = nullptr;
  PFN_vkDestroyFence destroyFence = nullptr;
  PFN_vkWaitForFences waitForFences = nullptr;
  PFN_vkResetFences resetFences = nullptr;
  CreateXlibSurfaceProc createXlibSurface = nullptr;
  CreateXcbSurfaceProc createXcbSurface = nullptr;
  CreateWaylandSurfaceProc createWaylandSurface = nullptr;
  VkInstance instance = VK_NULL_HANDLE;
  VkPhysicalDevice physical = VK_NULL_HANDLE;
  VkDevice device = VK_NULL_HANDLE;
  VkQueue queue = VK_NULL_HANDLE;
  uint32_t family = 0;
  sk_sp<GrDirectContext> context;
  bool valid = false;
  bool surfaceExtension = false;
  bool xlibExtension = false;
  bool xcbExtension = false;
  bool waylandExtension = false;
  bool swapchainExtension = false;
  VkSurfaceKHR surface = VK_NULL_HANDLE;
  uint32_t surfaceKind = 0;
  bool surfaceReady = false;
  VkSwapchainKHR swapchain = VK_NULL_HANDLE;
  VkFormat swapchainFormat = VK_FORMAT_UNDEFINED;
  VkExtent2D swapchainExtent{};
  VkImageUsageFlags swapchainUsage = 0;
  uint32_t requestedWidth = 0;
  uint32_t requestedHeight = 0;
  std::vector<VkImage> swapchainImages;
  std::vector<sk_sp<SkSurface>> swapSurfaces;
  std::vector<VkSemaphore> renderSemaphores;
  static constexpr uint32_t frameSlots = 2;
  std::array<VkSemaphore, frameSlots> acquireSemaphores{};
  std::array<VkFence, frameSlots> frameFences{};
  std::array<bool, frameSlots> frameFencePending{};
  uint32_t frameSlot = 0;
  bool recreatePending = false;
  std::unique_ptr<skgpu::VulkanExtensions> extensions;

  ~SkiaVulkan() { destroy(); }

  void destroySwapchainState() {
    swapSurfaces.clear();
    if (context) context->flushAndSubmit(GrSyncCpu::kYes);
    if (device && deviceWaitIdle) deviceWaitIdle(device);
    if (device && destroySemaphore) {
      for (auto semaphore : renderSemaphores)
        if (semaphore) destroySemaphore(device, semaphore, nullptr);
      for (auto semaphore : acquireSemaphores)
        if (semaphore) destroySemaphore(device, semaphore, nullptr);
    }
    renderSemaphores.clear();
    acquireSemaphores.fill(VK_NULL_HANDLE);
    if (device && destroyFence)
      for (auto fence : frameFences)
        if (fence) destroyFence(device, fence, nullptr);
    frameFences.fill(VK_NULL_HANDLE);
    frameFencePending.fill(false);
    frameSlot = 0;
    if (swapchain && device && destroySwapchainProc) destroySwapchainProc(device, swapchain, nullptr);
    swapchain = VK_NULL_HANDLE;
    swapchainImages.clear();
    swapchainFormat = VK_FORMAT_UNDEFINED;
    swapchainExtent = {};
    swapchainUsage = 0;
    requestedWidth = 0;
    requestedHeight = 0;
    recreatePending = false;
  }

  void destroySurfaceState() {
    destroySwapchainState();
    if (surface && instance && destroySurface) destroySurface(instance, surface, nullptr);
    surface = VK_NULL_HANDLE;
    surfaceKind = 0;
    surfaceReady = false;
  }

  void destroy() {
    if (surface || swapchain || !swapSurfaces.empty()) {
      destroySurfaceState();
    } else {
      if (context) context->flushAndSubmit(GrSyncCpu::kYes);
      if (device && deviceWaitIdle) deviceWaitIdle(device);
    }
    context.reset();
    extensions.reset();
    if (device && destroyDevice) destroyDevice(device, nullptr);
    device = VK_NULL_HANDLE;
    if (instance && destroyInstance) destroyInstance(instance, nullptr);
    instance = VK_NULL_HANDLE;
    if (library) dlclose(library);
    library = nullptr;
    physical = VK_NULL_HANDLE;
    queue = VK_NULL_HANDLE;
    valid = false;
  }
};

namespace {
template <typename T>
T loadSymbol(void *library, const char *name) {
  return reinterpret_cast<T>(dlsym(library, name));
}

PFN_vkVoidFunction procLookup(const char *name, VkInstance instance, VkDevice device, SkiaVulkan *self) {
  if (device != VK_NULL_HANDLE && self->getDeviceProcAddr) {
    auto fn = self->getDeviceProcAddr(device, name);
    if (fn) return fn;
  }
  if (self->getInstanceProcAddr) {
    if (instance != VK_NULL_HANDLE) {
      auto fn = self->getInstanceProcAddr(instance, name);
      if (fn) return fn;
    }
    auto fn = self->getInstanceProcAddr(VK_NULL_HANDLE, name);
    if (fn) return fn;
    if (self->instance != VK_NULL_HANDLE) return self->getInstanceProcAddr(self->instance, name);
  }
  return nullptr;
}

template <typename T>
bool loadProc(SkiaVulkan &self, VkInstance instance, VkDevice device, const char *name, T &out) {
  out = reinterpret_cast<T>(procLookup(name, instance, device, &self));
  return out != nullptr;
}

int deviceRank(VkPhysicalDeviceType type) {
  switch (type) {
    case VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU: return 0;
    case VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU: return 1;
    case VK_PHYSICAL_DEVICE_TYPE_VIRTUAL_GPU: return 2;
    case VK_PHYSICAL_DEVICE_TYPE_CPU: return 3;
    default: return 4;
  }
}

bool pickPhysicalDevice(SkiaVulkan &self, VkPhysicalDevice &chosen, uint32_t &chosenFamily) {
  uint32_t count = 0;
  if (self.enumeratePhysicalDevices(self.instance, &count, nullptr) != VK_SUCCESS || count == 0) return false;
  std::vector<VkPhysicalDevice> devices(count);
  if (self.enumeratePhysicalDevices(self.instance, &count, devices.data()) != VK_SUCCESS) return false;
  int bestRank = 100;
  bool found = false;
  for (auto physical : devices) {
    VkPhysicalDeviceProperties properties{};
    self.getPhysicalDeviceProperties(physical, &properties);
    if (properties.apiVersion < VK_API_VERSION_1_1) continue;
    uint32_t familyCount = 0;
    self.getPhysicalDeviceQueueFamilyProperties(physical, &familyCount, nullptr);
    if (!familyCount) continue;
    std::vector<VkQueueFamilyProperties> families(familyCount);
    self.getPhysicalDeviceQueueFamilyProperties(physical, &familyCount, families.data());
    uint32_t family = 0;
    bool hasGraphics = false;
    for (uint32_t i = 0; i < familyCount; ++i) {
      if (families[i].queueFlags & VK_QUEUE_GRAPHICS_BIT) {
        family = i;
        hasGraphics = true;
        break;
      }
    }
    if (!hasGraphics) continue;
    auto rank = deviceRank(properties.deviceType);
    if (found && bestRank <= rank) continue;
    found = true;
    bestRank = rank;
    chosen = physical;
    chosenFamily = family;
  }
  return found;
}

bool nameInList(const std::vector<VkExtensionProperties> &items, const char *name) {
  for (const auto &entry : items)
    if (std::strcmp(entry.extensionName, name) == 0) return true;
  return false;
}

bool listInstanceExtensions(SkiaVulkan &self, std::vector<VkExtensionProperties> &out) {
  if (!self.enumerateInstanceExtensionProperties) return false;
  uint32_t count = 0;
  if (self.enumerateInstanceExtensionProperties(nullptr, &count, nullptr) != VK_SUCCESS) return false;
  if (!count) return true;
  out.resize(count);
  if (self.enumerateInstanceExtensionProperties(nullptr, &count, out.data()) != VK_SUCCESS) return false;
  out.resize(count);
  return true;
}

bool listDeviceExtensions(SkiaVulkan &self, std::vector<VkExtensionProperties> &out) {
  if (!self.enumerateDeviceExtensionProperties) return false;
  uint32_t count = 0;
  if (self.enumerateDeviceExtensionProperties(self.physical, nullptr, &count, nullptr) != VK_SUCCESS) return false;
  if (!count) return true;
  out.resize(count);
  if (self.enumerateDeviceExtensionProperties(self.physical, nullptr, &count, out.data()) != VK_SUCCESS) return false;
  out.resize(count);
  return true;
}

VkCompositeAlphaFlagBitsKHR chooseCompositeAlpha(VkCompositeAlphaFlagsKHR flags) {
  const VkCompositeAlphaFlagBitsKHR options[] = {
      VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR,
      VK_COMPOSITE_ALPHA_PRE_MULTIPLIED_BIT_KHR,
      VK_COMPOSITE_ALPHA_POST_MULTIPLIED_BIT_KHR,
      VK_COMPOSITE_ALPHA_INHERIT_BIT_KHR,
  };
  for (auto option : options)
    if (flags & option) return option;
  return static_cast<VkCompositeAlphaFlagBitsKHR>(0);
}

VkPresentModeKHR choosePresentMode(const std::vector<VkPresentModeKHR> &modes, bool uncapped) {
  auto has = [&](VkPresentModeKHR mode) { return std::find(modes.begin(), modes.end(), mode) != modes.end(); };
  if (uncapped) {
    if (has(VK_PRESENT_MODE_MAILBOX_KHR)) return VK_PRESENT_MODE_MAILBOX_KHR;
    if (has(VK_PRESENT_MODE_IMMEDIATE_KHR)) return VK_PRESENT_MODE_IMMEDIATE_KHR;
  }
  if (has(VK_PRESENT_MODE_FIFO_KHR)) return VK_PRESENT_MODE_FIFO_KHR;
  return modes.empty() ? VK_PRESENT_MODE_FIFO_KHR : modes.front();
}

bool chooseFormat(const std::vector<VkSurfaceFormatKHR> &formats, VkFormat &format, VkColorSpaceKHR &colorSpace) {
  if (formats.empty()) return false;
  if (formats.size() == 1 && formats[0].format == VK_FORMAT_UNDEFINED) {
    format = VK_FORMAT_B8G8R8A8_UNORM;
    colorSpace = formats[0].colorSpace;
    return true;
  }
  for (auto preferred : {VK_FORMAT_B8G8R8A8_UNORM, VK_FORMAT_R8G8B8A8_UNORM}) {
    for (const auto &entry : formats) {
      if (entry.format != preferred) continue;
      format = entry.format;
      colorSpace = entry.colorSpace;
      return true;
    }
  }
  return false;
}

bool createSwapchain(SkiaVulkan &self, uint32_t width, uint32_t height) {
  if (!self.context || !self.surface || !self.swapchainExtension) return false;
  if (!self.getSurfaceCapabilities || !self.getSurfaceFormats || !self.getSurfacePresentModes ||
      !self.createSwapchainProc || !self.getSwapchainImagesProc || !self.createSemaphore || !self.createFence)
    return false;
  if (self.swapchain || !self.swapSurfaces.empty() || !self.renderSemaphores.empty()) self.destroySwapchainState();
  auto fail = [&] {
    self.destroySwapchainState();
    return false;
  };
  VkSurfaceCapabilitiesKHR capabilities{};
  if (self.getSurfaceCapabilities(self.physical, self.surface, &capabilities) != VK_SUCCESS) return fail();
  VkExtent2D extent{};
  if (capabilities.currentExtent.width != UINT32_MAX && capabilities.currentExtent.height != UINT32_MAX) {
    extent = capabilities.currentExtent;
  } else {
    if (capabilities.maxImageExtent.width == 0 || capabilities.maxImageExtent.height == 0) return fail();
    extent.width = std::clamp(width, capabilities.minImageExtent.width, capabilities.maxImageExtent.width);
    extent.height = std::clamp(height, capabilities.minImageExtent.height, capabilities.maxImageExtent.height);
  }
  if (extent.width == 0 || extent.height == 0) return fail();
  uint32_t formatCount = 0;
  if (self.getSurfaceFormats(self.physical, self.surface, &formatCount, nullptr) != VK_SUCCESS || !formatCount)
    return fail();
  std::vector<VkSurfaceFormatKHR> formats(formatCount);
  if (self.getSurfaceFormats(self.physical, self.surface, &formatCount, formats.data()) != VK_SUCCESS) return fail();
  formats.resize(formatCount);
  VkFormat format = VK_FORMAT_UNDEFINED;
  VkColorSpaceKHR colorSpace = VK_COLOR_SPACE_SRGB_NONLINEAR_KHR;
  if (!chooseFormat(formats, format, colorSpace)) return fail();
  uint32_t modeCount = 0;
  if (self.getSurfacePresentModes(self.physical, self.surface, &modeCount, nullptr) != VK_SUCCESS || !modeCount)
    return fail();
  std::vector<VkPresentModeKHR> modes(modeCount);
  if (self.getSurfacePresentModes(self.physical, self.surface, &modeCount, modes.data()) != VK_SUCCESS) return fail();
  modes.resize(modeCount);
  const char *uncap = std::getenv("UNIKIT_UNCAP_FPS");
  const bool uncapped = uncap && std::string_view(uncap) == "1";
  auto presentMode = choosePresentMode(modes, uncapped);
  const VkImageUsageFlags usage = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT |
                                  VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
  if ((capabilities.supportedUsageFlags & usage) != usage) return fail();
  auto compositeAlpha = chooseCompositeAlpha(capabilities.supportedCompositeAlpha);
  if (!compositeAlpha) return fail();
  if (capabilities.minImageCount == UINT32_MAX) return fail();
  uint32_t imageCount = capabilities.minImageCount + 1;
  if (capabilities.maxImageCount > 0 && imageCount > capabilities.maxImageCount)
    imageCount = capabilities.maxImageCount;
  if (imageCount < capabilities.minImageCount) imageCount = capabilities.minImageCount;
  if (imageCount == 0) imageCount = 1;
  VkSurfaceTransformFlagBitsKHR preTransform =
      (capabilities.supportedTransforms & VK_SURFACE_TRANSFORM_IDENTITY_BIT_KHR)
          ? VK_SURFACE_TRANSFORM_IDENTITY_BIT_KHR
          : capabilities.currentTransform;
  VkSwapchainCreateInfoKHR createInfo{};
  createInfo.sType = VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR;
  createInfo.surface = self.surface;
  createInfo.minImageCount = imageCount;
  createInfo.imageFormat = format;
  createInfo.imageColorSpace = colorSpace;
  createInfo.imageExtent = extent;
  createInfo.imageArrayLayers = 1;
  createInfo.imageUsage = usage;
  createInfo.imageSharingMode = VK_SHARING_MODE_EXCLUSIVE;
  createInfo.preTransform = preTransform;
  createInfo.compositeAlpha = compositeAlpha;
  createInfo.presentMode = presentMode;
  createInfo.clipped = VK_TRUE;
  if (self.createSwapchainProc(self.device, &createInfo, nullptr, &self.swapchain) != VK_SUCCESS ||
      self.swapchain == VK_NULL_HANDLE) {
    self.swapchain = VK_NULL_HANDLE;
    return fail();
  }
  uint32_t swapchainImageCount = 0;
  if (self.getSwapchainImagesProc(self.device, self.swapchain, &swapchainImageCount, nullptr) != VK_SUCCESS ||
      !swapchainImageCount)
    return fail();
  self.swapchainImages.resize(swapchainImageCount);
  if (self.getSwapchainImagesProc(self.device, self.swapchain, &swapchainImageCount, self.swapchainImages.data()) !=
      VK_SUCCESS)
    return fail();
  self.swapchainImages.resize(swapchainImageCount);
  self.swapSurfaces.assign(swapchainImageCount, nullptr);
  VkSemaphoreCreateInfo semaphoreInfo{};
  semaphoreInfo.sType = VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO;
  for (uint32_t i = 0; i < swapchainImageCount; ++i) {
    VkSemaphore semaphore = VK_NULL_HANDLE;
    if (self.createSemaphore(self.device, &semaphoreInfo, nullptr, &semaphore) != VK_SUCCESS || !semaphore)
      return fail();
    self.renderSemaphores.push_back(semaphore);
  }
  VkFenceCreateInfo fenceInfo{};
  fenceInfo.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
  for (uint32_t i = 0; i < SkiaVulkan::frameSlots; ++i) {
    VkSemaphore semaphore = VK_NULL_HANDLE;
    if (self.createSemaphore(self.device, &semaphoreInfo, nullptr, &semaphore) != VK_SUCCESS || !semaphore)
      return fail();
    self.acquireSemaphores[i] = semaphore;
    VkFence fence = VK_NULL_HANDLE;
    if (self.createFence(self.device, &fenceInfo, nullptr, &fence) != VK_SUCCESS || !fence) return fail();
    self.frameFences[i] = fence;
  }
  self.swapchainFormat = format;
  self.swapchainExtent = extent;
  self.swapchainUsage = usage;
  self.requestedWidth = width;
  self.requestedHeight = height;
  self.frameSlot = 0;
  self.frameFencePending.fill(false);
  self.recreatePending = false;
  return true;
}

void consumeAcquireSemaphore(SkiaVulkan &self, uint32_t slot, VkSemaphore semaphore) {
  if (!self.queueSubmit || !self.frameFences[slot]) return;
  VkPipelineStageFlags stage = VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT;
  VkSubmitInfo submit{};
  submit.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
  submit.waitSemaphoreCount = 1;
  submit.pWaitSemaphores = &semaphore;
  submit.pWaitDstStageMask = &stage;
  if (self.queueSubmit(self.queue, 1, &submit, self.frameFences[slot]) == VK_SUCCESS)
    self.frameFencePending[slot] = true;
}

bool signalFrameFence(SkiaVulkan &self, uint32_t slot) {
  if (!self.queueSubmit || !self.frameFences[slot]) return false;
  VkSubmitInfo submit{};
  submit.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
  if (self.queueSubmit(self.queue, 1, &submit, self.frameFences[slot]) != VK_SUCCESS) return false;
  self.frameFencePending[slot] = true;
  return true;
}
}

SkiaVulkan *skiaVulkanCreate() {
  const char *gpu = std::getenv("UNIKIT_SKIA_GPU");
  if (!gpu || std::string_view(gpu) != "1") return nullptr;
  auto self = std::make_unique<SkiaVulkan>();
  self->library = dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
  if (!self->library) self->library = dlopen("libvulkan.so", RTLD_NOW | RTLD_LOCAL);
  if (!self->library) return nullptr;
  self->getInstanceProcAddr = loadSymbol<PFN_vkGetInstanceProcAddr>(self->library, "vkGetInstanceProcAddr");
  self->createInstance = loadSymbol<PFN_vkCreateInstance>(self->library, "vkCreateInstance");
  self->enumerateInstanceExtensionProperties =
      loadSymbol<PFN_vkEnumerateInstanceExtensionProperties>(self->library, "vkEnumerateInstanceExtensionProperties");
  if (!self->getInstanceProcAddr || !self->createInstance) return nullptr;
  std::vector<VkExtensionProperties> availableInstanceExtensions;
  if (!listInstanceExtensions(*self, availableInstanceExtensions)) availableInstanceExtensions.clear();
  std::vector<const char *> enabledInstanceExtensions;
  if (nameInList(availableInstanceExtensions, VK_KHR_SURFACE_EXTENSION_NAME)) {
    self->surfaceExtension = true;
    enabledInstanceExtensions.push_back(VK_KHR_SURFACE_EXTENSION_NAME);
    if (nameInList(availableInstanceExtensions, kXlibSurfaceExtension)) {
      self->xlibExtension = true;
      enabledInstanceExtensions.push_back(kXlibSurfaceExtension);
    }
    if (nameInList(availableInstanceExtensions, kXcbSurfaceExtension)) {
      self->xcbExtension = true;
      enabledInstanceExtensions.push_back(kXcbSurfaceExtension);
    }
    if (nameInList(availableInstanceExtensions, kWaylandSurfaceExtension)) {
      self->waylandExtension = true;
      enabledInstanceExtensions.push_back(kWaylandSurfaceExtension);
    }
  }
  VkApplicationInfo application{};
  application.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
  application.pApplicationName = "UniKit";
  application.applicationVersion = VK_MAKE_VERSION(1, 0, 0);
  application.pEngineName = "UniKit";
  application.engineVersion = VK_MAKE_VERSION(1, 0, 0);
  application.apiVersion = VK_API_VERSION_1_1;
  VkInstanceCreateInfo instanceInfo{};
  instanceInfo.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
  instanceInfo.pApplicationInfo = &application;
  instanceInfo.enabledExtensionCount = uint32_t(enabledInstanceExtensions.size());
  instanceInfo.ppEnabledExtensionNames = enabledInstanceExtensions.empty() ? nullptr : enabledInstanceExtensions.data();
  VkResult instanceResult = self->createInstance(&instanceInfo, nullptr, &self->instance);
  if (instanceResult != VK_SUCCESS && !enabledInstanceExtensions.empty()) {
    self->surfaceExtension = false;
    self->xlibExtension = false;
    self->xcbExtension = false;
    self->waylandExtension = false;
    enabledInstanceExtensions.clear();
    instanceInfo.enabledExtensionCount = 0;
    instanceInfo.ppEnabledExtensionNames = nullptr;
    instanceResult = self->createInstance(&instanceInfo, nullptr, &self->instance);
  }
  if (instanceResult != VK_SUCCESS) return nullptr;
  if (!loadProc(*self, self->instance, VK_NULL_HANDLE, "vkDestroyInstance", self->destroyInstance) ||
      !loadProc(*self, self->instance, VK_NULL_HANDLE, "vkEnumeratePhysicalDevices", self->enumeratePhysicalDevices) ||
      !loadProc(*self, self->instance, VK_NULL_HANDLE, "vkGetPhysicalDeviceProperties",
                self->getPhysicalDeviceProperties) ||
      !loadProc(*self, self->instance, VK_NULL_HANDLE, "vkGetPhysicalDeviceQueueFamilyProperties",
                self->getPhysicalDeviceQueueFamilyProperties) ||
      !loadProc(*self, self->instance, VK_NULL_HANDLE, "vkCreateDevice", self->createDevice) ||
      !loadProc(*self, self->instance, VK_NULL_HANDLE, "vkGetDeviceProcAddr", self->getDeviceProcAddr))
    return nullptr;
  loadProc(*self, self->instance, VK_NULL_HANDLE, "vkEnumerateDeviceExtensionProperties",
           self->enumerateDeviceExtensionProperties);
  loadProc(*self, self->instance, VK_NULL_HANDLE, "vkDestroySurfaceKHR", self->destroySurface);
  loadProc(*self, self->instance, VK_NULL_HANDLE, "vkGetPhysicalDeviceSurfaceSupportKHR", self->getSurfaceSupport);
  loadProc(*self, self->instance, VK_NULL_HANDLE, "vkGetPhysicalDeviceSurfaceCapabilitiesKHR",
           self->getSurfaceCapabilities);
  loadProc(*self, self->instance, VK_NULL_HANDLE, "vkGetPhysicalDeviceSurfaceFormatsKHR", self->getSurfaceFormats);
  loadProc(*self, self->instance, VK_NULL_HANDLE, "vkGetPhysicalDeviceSurfacePresentModesKHR",
           self->getSurfacePresentModes);
  if (self->xlibExtension)
    loadProc(*self, self->instance, VK_NULL_HANDLE, "vkCreateXlibSurfaceKHR", self->createXlibSurface);
  if (self->xcbExtension)
    loadProc(*self, self->instance, VK_NULL_HANDLE, "vkCreateXcbSurfaceKHR", self->createXcbSurface);
  if (self->waylandExtension)
    loadProc(*self, self->instance, VK_NULL_HANDLE, "vkCreateWaylandSurfaceKHR", self->createWaylandSurface);
  if (!pickPhysicalDevice(*self, self->physical, self->family)) return nullptr;
  std::vector<VkExtensionProperties> availableDeviceExtensions;
  if (!listDeviceExtensions(*self, availableDeviceExtensions)) availableDeviceExtensions.clear();
  std::vector<const char *> enabledDeviceExtensions;
  if (nameInList(availableDeviceExtensions, VK_KHR_SWAPCHAIN_EXTENSION_NAME)) {
    self->swapchainExtension = true;
    enabledDeviceExtensions.push_back(VK_KHR_SWAPCHAIN_EXTENSION_NAME);
  }
  float priority = 1.f;
  VkDeviceQueueCreateInfo queueInfo{};
  queueInfo.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
  queueInfo.queueFamilyIndex = self->family;
  queueInfo.queueCount = 1;
  queueInfo.pQueuePriorities = &priority;
  VkDeviceCreateInfo deviceInfo{};
  deviceInfo.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
  deviceInfo.queueCreateInfoCount = 1;
  deviceInfo.pQueueCreateInfos = &queueInfo;
  deviceInfo.enabledExtensionCount = uint32_t(enabledDeviceExtensions.size());
  deviceInfo.ppEnabledExtensionNames = enabledDeviceExtensions.empty() ? nullptr : enabledDeviceExtensions.data();
  VkResult deviceResult = self->createDevice(self->physical, &deviceInfo, nullptr, &self->device);
  if (deviceResult != VK_SUCCESS && !enabledDeviceExtensions.empty()) {
    self->device = VK_NULL_HANDLE;
    self->swapchainExtension = false;
    enabledDeviceExtensions.clear();
    deviceInfo.enabledExtensionCount = 0;
    deviceInfo.ppEnabledExtensionNames = nullptr;
    deviceResult = self->createDevice(self->physical, &deviceInfo, nullptr, &self->device);
  }
  if (deviceResult != VK_SUCCESS) return nullptr;
  if (!loadProc(*self, self->instance, self->device, "vkDestroyDevice", self->destroyDevice) ||
      !loadProc(*self, self->instance, self->device, "vkGetDeviceQueue", self->getDeviceQueue) ||
      !loadProc(*self, self->instance, self->device, "vkDeviceWaitIdle", self->deviceWaitIdle) ||
      !loadProc(*self, self->instance, self->device, "vkQueueSubmit", self->queueSubmit) ||
      !loadProc(*self, self->instance, self->device, "vkCreateSemaphore", self->createSemaphore) ||
      !loadProc(*self, self->instance, self->device, "vkDestroySemaphore", self->destroySemaphore) ||
      !loadProc(*self, self->instance, self->device, "vkCreateFence", self->createFence) ||
      !loadProc(*self, self->instance, self->device, "vkDestroyFence", self->destroyFence) ||
      !loadProc(*self, self->instance, self->device, "vkWaitForFences", self->waitForFences) ||
      !loadProc(*self, self->instance, self->device, "vkResetFences", self->resetFences))
    return nullptr;
  if (self->swapchainExtension) {
    loadProc(*self, self->instance, self->device, "vkCreateSwapchainKHR", self->createSwapchainProc);
    loadProc(*self, self->instance, self->device, "vkDestroySwapchainKHR", self->destroySwapchainProc);
    loadProc(*self, self->instance, self->device, "vkGetSwapchainImagesKHR", self->getSwapchainImagesProc);
    loadProc(*self, self->instance, self->device, "vkAcquireNextImageKHR", self->acquireNextImage);
    loadProc(*self, self->instance, self->device, "vkQueuePresentKHR", self->queuePresent);
    if (!self->createSwapchainProc || !self->destroySwapchainProc || !self->getSwapchainImagesProc ||
        !self->acquireNextImage || !self->queuePresent)
      self->swapchainExtension = false;
  }
  self->getDeviceQueue(self->device, self->family, 0, &self->queue);
  if (!self->queue) return nullptr;
  skgpu::VulkanBackendContext backend;
  backend.fInstance = self->instance;
  backend.fPhysicalDevice = self->physical;
  backend.fDevice = self->device;
  backend.fQueue = self->queue;
  backend.fGraphicsQueueIndex = self->family;
  backend.fMaxAPIVersion = VK_API_VERSION_1_1;
  backend.fGetProc = [self = self.get()](const char *name, VkInstance instance, VkDevice device) {
    return procLookup(name, instance, device, self);
  };
  self->extensions = std::make_unique<skgpu::VulkanExtensions>();
  self->extensions->init(backend.fGetProc, self->instance, self->physical, uint32_t(enabledInstanceExtensions.size()),
                         enabledInstanceExtensions.empty() ? nullptr : enabledInstanceExtensions.data(),
                         uint32_t(enabledDeviceExtensions.size()),
                         enabledDeviceExtensions.empty() ? nullptr : enabledDeviceExtensions.data());
  backend.fVkExtensions = self->extensions.get();
  auto allocator = skgpu::VulkanMemoryAllocators::Make(backend, static_cast<skgpu::ThreadSafe>(false));
  if (!allocator) return nullptr;
  backend.fMemoryAllocator = std::move(allocator);
  self->context = GrDirectContexts::MakeVulkan(backend);
  if (!self->context) return nullptr;
  self->valid = true;
  return self.release();
}

void skiaVulkanDestroy(SkiaVulkan *vulkan) { delete vulkan; }

bool skiaVulkanActive(const SkiaVulkan *vulkan) { return vulkan && vulkan->valid && vulkan->context; }

sk_sp<SkSurface> skiaVulkanSurface(SkiaVulkan *vulkan, int width, int height) {
  if (!skiaVulkanActive(vulkan) || width <= 0 || height <= 0) return nullptr;
  auto info = SkImageInfo::Make(width, height, kBGRA_8888_SkColorType, kPremul_SkAlphaType, nullptr);
  return SkSurfaces::RenderTarget(vulkan->context.get(), skgpu::Budgeted::kYes, info, 0,
                                  kTopLeft_GrSurfaceOrigin, nullptr);
}

bool skiaVulkanSubmit(SkiaVulkan *vulkan, SkSurface &surface) {
  if (!skiaVulkanActive(vulkan)) return false;
  auto result = vulkan->context->flushAndSubmit(&surface, GrSyncCpu::kNo);
  return result.fSuccess;
}

bool skiaVulkanReadPixels(SkiaVulkan *vulkan, SkSurface &surface, uint32_t *pixels, int width, int height) {
  if (!skiaVulkanActive(vulkan) || !pixels || width <= 0 || height <= 0) return false;
  if (surface.width() != width || surface.height() != height) return false;
  auto info = SkImageInfo::Make(width, height, kBGRA_8888_SkColorType, kPremul_SkAlphaType, nullptr);
  return surface.readPixels(info, pixels, size_t(width) * 4, 0, 0);
}

bool skiaVulkanAttachSurface(SkiaVulkan *vulkan, uint32_t kind, void *display, uintptr_t window) {
  if (!vulkan || !skiaVulkanActive(vulkan) || kind < 1 || kind > 3 || !display || !window) return false;
  if (!vulkan->surfaceExtension || !vulkan->swapchainExtension || !vulkan->getSurfaceSupport ||
      !vulkan->destroySurface)
    return false;
  if (vulkan->surface) vulkan->destroySurfaceState();
  VkSurfaceKHR surface = VK_NULL_HANDLE;
  VkResult result = VK_ERROR_INITIALIZATION_FAILED;
  if (kind == 1) {
    if (!vulkan->xlibExtension || !vulkan->createXlibSurface) return false;
    XlibSurfaceCreateInfo info{};
    info.sType = VK_STRUCTURE_TYPE_XLIB_SURFACE_CREATE_INFO_KHR;
    info.dpy = display;
    info.window = static_cast<unsigned long>(window);
    result = vulkan->createXlibSurface(vulkan->instance, &info, nullptr, &surface);
  } else if (kind == 2) {
    if (!vulkan->xcbExtension || !vulkan->createXcbSurface || window > UINT32_MAX) return false;
    XcbSurfaceCreateInfo info{};
    info.sType = VK_STRUCTURE_TYPE_XCB_SURFACE_CREATE_INFO_KHR;
    info.connection = display;
    info.window = static_cast<uint32_t>(window);
    result = vulkan->createXcbSurface(vulkan->instance, &info, nullptr, &surface);
  } else {
    if (!vulkan->waylandExtension || !vulkan->createWaylandSurface) return false;
    WaylandSurfaceCreateInfo info{};
    info.sType = VK_STRUCTURE_TYPE_WAYLAND_SURFACE_CREATE_INFO_KHR;
    info.display = display;
    info.surface = reinterpret_cast<void *>(window);
    result = vulkan->createWaylandSurface(vulkan->instance, &info, nullptr, &surface);
  }
  if ((result != VK_SUCCESS && result != VK_SUBOPTIMAL_KHR) || surface == VK_NULL_HANDLE) {
    if (surface && vulkan->destroySurface) vulkan->destroySurface(vulkan->instance, surface, nullptr);
    return false;
  }
  VkBool32 supported = VK_FALSE;
  if (vulkan->getSurfaceSupport(vulkan->physical, vulkan->family, surface, &supported) != VK_SUCCESS ||
      !supported) {
    vulkan->destroySurface(vulkan->instance, surface, nullptr);
    return false;
  }
  vulkan->surface = surface;
  vulkan->surfaceKind = kind;
  vulkan->surfaceReady = true;
  return true;
}

void skiaVulkanDetachSurface(SkiaVulkan *vulkan) {
  if (!vulkan) return;
  if (vulkan->surface || vulkan->swapchain || !vulkan->swapSurfaces.empty()) vulkan->destroySurfaceState();
}

bool skiaVulkanSwapchainReady(const SkiaVulkan *vulkan) {
  return vulkan && vulkan->valid && vulkan->context && vulkan->surfaceReady && vulkan->surface != VK_NULL_HANDLE &&
         vulkan->swapchainExtension;
}

bool skiaVulkanPresent(SkiaVulkan *vulkan, int width, int height, const std::function<void(SkSurface &)> &draw) {
  if (!skiaVulkanSwapchainReady(vulkan) || width <= 0 || height <= 0 || !draw) return false;
  auto &self = *vulkan;
  for (int attempt = 0; attempt < 2; ++attempt) {
    if (!self.swapchain || self.recreatePending || self.requestedWidth != uint32_t(width) ||
        self.requestedHeight != uint32_t(height)) {
      if (!createSwapchain(self, uint32_t(width), uint32_t(height))) return false;
    }
    uint32_t slot = self.frameSlot;
    if (self.frameFencePending[slot]) {
      if (!self.waitForFences ||
          self.waitForFences(self.device, 1, &self.frameFences[slot], VK_TRUE, UINT64_MAX) != VK_SUCCESS) {
        self.destroySwapchainState();
        return false;
      }
      if (self.resetFences(self.device, 1, &self.frameFences[slot]) != VK_SUCCESS) {
        self.destroySwapchainState();
        return false;
      }
      self.frameFencePending[slot] = false;
    }
    VkSemaphore acquireSemaphore = self.acquireSemaphores[slot];
    if (!acquireSemaphore || !self.acquireNextImage || !self.queuePresent) {
      self.destroySwapchainState();
      return false;
    }
    uint32_t imageIndex = 0;
    VkResult acquireResult =
        self.acquireNextImage(self.device, self.swapchain, 1000000000ULL, acquireSemaphore, VK_NULL_HANDLE, &imageIndex);
    if (acquireResult == VK_ERROR_OUT_OF_DATE_KHR) {
      self.destroySwapchainState();
      if (attempt == 0) continue;
      return false;
    }
    if (acquireResult == VK_SUBOPTIMAL_KHR) {
      self.recreatePending = true;
    } else if (acquireResult != VK_SUCCESS) {
      self.destroySwapchainState();
      return false;
    }
    if (imageIndex >= self.swapchainImages.size() || imageIndex >= self.swapSurfaces.size()) {
      consumeAcquireSemaphore(self, slot, acquireSemaphore);
      self.destroySwapchainState();
      return false;
    }
    if (!self.swapSurfaces[imageIndex]) {
      GrVkImageInfo imageInfo{};
      imageInfo.fImage = self.swapchainImages[imageIndex];
      imageInfo.fImageTiling = VK_IMAGE_TILING_OPTIMAL;
      imageInfo.fImageLayout = VK_IMAGE_LAYOUT_UNDEFINED;
      imageInfo.fFormat = self.swapchainFormat;
      imageInfo.fImageUsageFlags = self.swapchainUsage;
      imageInfo.fSampleCount = 1;
      imageInfo.fLevelCount = 1;
      imageInfo.fCurrentQueueFamily = self.family;
      imageInfo.fSharingMode = VK_SHARING_MODE_EXCLUSIVE;
      auto renderTarget =
          GrBackendRenderTargets::MakeVk(int(self.swapchainExtent.width), int(self.swapchainExtent.height), imageInfo);
      if (!renderTarget.isValid()) {
        consumeAcquireSemaphore(self, slot, acquireSemaphore);
        self.destroySwapchainState();
        return false;
      }
      SkColorType colorType = self.swapchainFormat == VK_FORMAT_B8G8R8A8_UNORM ? kBGRA_8888_SkColorType
                                                                                : kRGBA_8888_SkColorType;
      auto surface = SkSurfaces::WrapBackendRenderTarget(self.context.get(), renderTarget, kTopLeft_GrSurfaceOrigin,
                                                         colorType, nullptr, nullptr);
      if (!surface) {
        consumeAcquireSemaphore(self, slot, acquireSemaphore);
        self.destroySwapchainState();
        return false;
      }
      self.swapSurfaces[imageIndex] = std::move(surface);
    }
    auto &surface = *self.swapSurfaces[imageIndex];
    GrBackendSemaphore waitSemaphore = GrBackendSemaphores::MakeVk(acquireSemaphore);
    if (!self.context->wait(1, &waitSemaphore, false)) {
      consumeAcquireSemaphore(self, slot, acquireSemaphore);
      self.destroySwapchainState();
      return false;
    }
    try {
      draw(surface);
    } catch (...) {
      self.context->flush(GrFlushInfo());
      self.context->submit(GrSyncCpu::kYes);
      self.destroySwapchainState();
      return false;
    }
    GrBackendSemaphore signalSemaphore = GrBackendSemaphores::MakeVk(self.renderSemaphores[imageIndex]);
    GrFlushInfo flushInfo{};
    flushInfo.fNumSemaphores = 1;
    flushInfo.fSignalSemaphores = &signalSemaphore;
    skgpu::MutableTextureState presentState =
        skgpu::MutableTextureStates::MakeVulkan(VK_IMAGE_LAYOUT_PRESENT_SRC_KHR, self.family);
    auto flushResult = self.context->flush(&surface, flushInfo, &presentState);
    if (!flushResult.fSuccess || flushResult.fSubmitted != GrSemaphoresSubmitted::kYes) {
      self.context->flushAndSubmit(GrSyncCpu::kYes);
      self.destroySwapchainState();
      return false;
    }
    if (!self.context->submit(GrSyncCpu::kNo)) {
      self.context->flushAndSubmit(GrSyncCpu::kYes);
      self.destroySwapchainState();
      return false;
    }
    if (!signalFrameFence(self, slot)) {
      self.context->flushAndSubmit(GrSyncCpu::kYes);
      self.destroySwapchainState();
      return false;
    }
    VkPresentInfoKHR presentInfo{};
    presentInfo.sType = VK_STRUCTURE_TYPE_PRESENT_INFO_KHR;
    presentInfo.waitSemaphoreCount = 1;
    presentInfo.pWaitSemaphores = &self.renderSemaphores[imageIndex];
    presentInfo.swapchainCount = 1;
    presentInfo.pSwapchains = &self.swapchain;
    presentInfo.pImageIndices = &imageIndex;
    VkResult presentResult = self.queuePresent(self.queue, &presentInfo);
    self.frameSlot = (slot + 1) % SkiaVulkan::frameSlots;
    if (presentResult == VK_ERROR_OUT_OF_DATE_KHR) {
      self.destroySwapchainState();
      return false;
    }
    if (presentResult == VK_SUBOPTIMAL_KHR) {
      self.recreatePending = true;
      return true;
    }
    if (presentResult != VK_SUCCESS) {
      self.destroySwapchainState();
      return false;
    }
    return true;
  }
  return false;
}
