#ifndef SPUR_MOBILE_IOS_BRIDGE_H
#define SPUR_MOBILE_IOS_BRIDGE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Exact 48-byte C ABI layout matching stdlib::gpu::GpuFrameInput and spur-web.
 * Touch/gesture events from MTKView are normalized into [0.0, 1.0].
 */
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
#elif defined(__cplusplus) && __cplusplus >= 201103L
static_assert(sizeof(SpurGpuFrameInput) == 48, "SpurGpuFrameInput must be 48 bytes");
#endif

/*
 * Metal 3 (Milestone G3) handoff descriptor passed from SpurMetalView.swift to
 * the SPUR native static library (libspur_app.a).
 * All Metal object pointers are unretained Objective-C bridge pointers owned by
 * the host MTKView for the lifetime of the session.
 */
typedef struct SpurMetalContext {
  void *mtl_device;
  void *mtl_command_queue;
  void *mtl_layer;
  uint32_t pixel_format;
  uint32_t preferred_frames_per_second;
  int32_t drawable_width;
  int32_t drawable_height;
  float scale_factor;
  const char *bundle_id;
  const char *shader_directory;
} SpurMetalContext;

typedef struct SpurAppState *SpurAppHandle;

/*
 * G3 Metal 3 driver external-device hook: registers the MTKView MTLDevice and
 * MTLCommandQueue so stdlib::gpu::metal reuses the host presentation device.
 */
void spur_mtl_register_external_device(void *mtl_device, void *mtl_command_queue);

/*
 * SPUR native mobile application lifecycle entrypoints exported by libspur_app.a.
 */
SpurAppHandle spur_app_init(const SpurMetalContext *context);

int32_t spur_app_frame(
    SpurAppHandle app,
    const SpurGpuFrameInput *input,
    void *current_drawable,
    void *render_pass_descriptor);

void spur_app_resize(SpurAppHandle app, int32_t width, int32_t height, float scale_factor);

void spur_app_shutdown(SpurAppHandle app);

#ifdef __cplusplus
}
#endif

#endif /* SPUR_MOBILE_IOS_BRIDGE_H */
