#ifndef SPUR_MOBILE_ANDROID_BRIDGE_H
#define SPUR_MOBILE_ANDROID_BRIDGE_H

#define VK_USE_PLATFORM_ANDROID_KHR 1

#include <android/asset_manager.h>
#include <android/native_window.h>
#include <stdint.h>
#include <vulkan/vulkan.h>
#include <vulkan/vulkan_android.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Exact 48-byte C ABI layout matching stdlib::gpu::GpuFrameInput and spur-web. */
typedef struct SpurGpuFrameInput {
  float time_seconds;
  float delta_seconds;
  int32_t width;
  int32_t height;
  float pointer_horizontal;
  float pointer_vertical;
  uint32_t pointer_down;
  int32_t key_code;
  float gamepad_horizontal;
  float gamepad_vertical;
  int32_t frame_index;
  uint32_t reserved_flags;
} SpurGpuFrameInput;

#if defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L
_Static_assert(sizeof(SpurGpuFrameInput) == 48, "SpurGpuFrameInput must be 48 bytes");
#endif

typedef struct SpurVulkanAndroidContext {
  ANativeWindow *native_window;
  AAssetManager *asset_manager;
  VkInstance vk_instance;
  VkSurfaceKHR vk_surface;
  int32_t surface_width;
  int32_t surface_height;
  uint32_t api_version;
  const char *bundle_id;
  const char *shader_directory;
} SpurVulkanAndroidContext;

typedef struct SpurAppState *SpurAppHandle;

void spur_vk_register_external_surface(VkInstance instance, VkSurfaceKHR surface);
SpurAppHandle spur_app_init_android(const SpurVulkanAndroidContext *context);
int32_t spur_app_frame_android(SpurAppHandle app, const SpurGpuFrameInput *input);
void spur_app_resize_android(SpurAppHandle app, int32_t width, int32_t height);
void spur_app_pause_android(SpurAppHandle app);
void spur_app_resume_android(SpurAppHandle app);
void spur_app_shutdown_android(SpurAppHandle app);

#ifdef __cplusplus
}
#endif

#endif /* SPUR_MOBILE_ANDROID_BRIDGE_H */
