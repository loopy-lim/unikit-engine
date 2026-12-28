#include <dlfcn.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

enum { VK_SUCCESS = 0, VK_ERROR_OUT_OF_HOST_MEMORY = -1, VK_ERROR_DEVICE_LOST = -4, VK_ERROR_MEMORY_MAP_FAILED = -5 };

typedef int32_t VkResult;
typedef uint32_t VkBool32;
typedef uint64_t VkDeviceSize;
typedef uint32_t VkMemoryMapFlags;
typedef void *VkInstance;
typedef void *VkDevice;
typedef void *VkQueue;
typedef uintptr_t VkFence;
typedef uintptr_t VkDeviceMemory;
typedef void (*PFN_vkVoidFunction)(void);
typedef PFN_vkVoidFunction (*PFN_vkGetInstanceProcAddr)(VkInstance instance, const char *name);
typedef PFN_vkVoidFunction (*PFN_vkGetDeviceProcAddr)(VkDevice device, const char *name);
typedef VkResult (*PFN_vkWaitForFences)(VkDevice device, uint32_t fenceCount, const VkFence *pFences, VkBool32 waitAll, uint64_t timeout);
typedef VkResult (*PFN_vkQueueSubmit)(VkQueue queue, uint32_t submitCount, const void *pSubmits, VkFence fence);
typedef VkResult (*PFN_vkMapMemory)(VkDevice device, VkDeviceMemory memory, VkDeviceSize offset, VkDeviceSize size, VkMemoryMapFlags flags, void **ppData);

static PFN_vkGetInstanceProcAddr instance_proc;
static PFN_vkGetDeviceProcAddr device_proc;
static PFN_vkWaitForFences wait_fences;
static PFN_vkQueueSubmit submit;
static PFN_vkMapMemory map_memory;

static int trigger(const char *kind) {
    const char *fault = getenv("UNIKIT_TEST_VULKAN_FAULT");
    const char *armed = getenv("UNIKIT_TEST_VULKAN_ARMED");
    static atomic_flag fired = ATOMIC_FLAG_INIT;
    if (!fault || !armed || strcmp(fault, kind) || access(armed, F_OK) || atomic_flag_test_and_set(&fired)) return 0;
    fprintf(stderr, "RENDER_FAILURE %s\n", kind);
    return 1;
}

static VkResult wait_call(VkDevice device, uint32_t count, const VkFence *fences, VkBool32 all, uint64_t timeout) {
    VkResult result = wait_fences(device, count, fences, all, timeout);
    return result == VK_SUCCESS && trigger("wait") ? VK_ERROR_DEVICE_LOST : result;
}

static VkResult submit_call(VkQueue queue, uint32_t count, const void *submits, VkFence fence) {
    return trigger("submit") ? VK_ERROR_OUT_OF_HOST_MEMORY : submit(queue, count, submits, fence);
}

static VkResult map_call(VkDevice device, VkDeviceMemory memory, VkDeviceSize offset, VkDeviceSize size, VkMemoryMapFlags flags, void **data) {
    return trigger("map") ? VK_ERROR_MEMORY_MAP_FAILED : map_memory(device, memory, offset, size, flags, data);
}

static PFN_vkVoidFunction device_call(VkDevice device, const char *name) {
    PFN_vkVoidFunction function = device_proc(device, name);
    if (!function) return NULL;
    if (!strcmp(name, "vkWaitForFences")) {
        wait_fences = (PFN_vkWaitForFences)function;
        return (PFN_vkVoidFunction)wait_call;
    }
    if (!strcmp(name, "vkQueueSubmit")) {
        submit = (PFN_vkQueueSubmit)function;
        return (PFN_vkVoidFunction)submit_call;
    }
    if (!strcmp(name, "vkMapMemory")) {
        map_memory = (PFN_vkMapMemory)function;
        return (PFN_vkVoidFunction)map_call;
    }
    return function;
}

PFN_vkVoidFunction vkGetInstanceProcAddr(VkInstance instance, const char *name) {
    if (!instance_proc) {
        void *loader = dlopen("/usr/lib/libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
        if (!loader) return NULL;
        instance_proc = (PFN_vkGetInstanceProcAddr)dlsym(loader, "vkGetInstanceProcAddr");
        if (!instance_proc || instance_proc == vkGetInstanceProcAddr) return NULL;
    }
    PFN_vkVoidFunction function = instance_proc(instance, name);
    if (function && !strcmp(name, "vkGetDeviceProcAddr")) {
        device_proc = (PFN_vkGetDeviceProcAddr)function;
        return (PFN_vkVoidFunction)device_call;
    }
    return function;
}
