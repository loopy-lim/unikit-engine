#include "mount.h"
#include "portable/frame-bridge.h"
#include "portable/frame-pacing.h"
#include "portable/compositor.h"
#include <include/core/SkBitmap.h>
#include <include/core/SkCanvas.h>
#include <memory_resource>
#include <react/renderer/components/view/ViewShadowNode.h>
#include <stdexcept>

static void checkEmitterLifetime() {
  using namespace facebook::react;
  struct EmitterStorage final : std::pmr::memory_resource {
    int live = 0;
    void *do_allocate(size_t bytes, size_t alignment) override {
      ++live;
      return std::pmr::new_delete_resource()->allocate(bytes, alignment);
    }
    void do_deallocate(void *p, size_t bytes, size_t alignment) override {
      --live;
      std::pmr::new_delete_resource()->deallocate(p, bytes, alignment);
    }
    bool do_is_equal(const memory_resource &other) const noexcept override { return this == &other; }
  } storage;
  Scene scene;
  auto mount = makeMount(&scene, 1);
  ShadowView view;
  view.componentName = ViewShadowNode::Name();
  view.componentHandle = ViewShadowNode::Handle();
  view.props = std::make_shared<ViewProps>();
  view.surfaceId = 1;
  view.tag = 2;
  for (int i = 0; i < 100; ++i) {
    view.eventEmitter = std::allocate_shared<ViewEventEmitter>(
        std::pmr::polymorphic_allocator<ViewEventEmitter>(&storage), nullptr, EventDispatcher::Weak{});
    mount.apply({1, 2 * i + 1, {ShadowViewMutation::CreateMutation(view)}, {}});
    if (!storage.live || !scene.nodes.contains(view.tag)) throw std::runtime_error("Missing mounted emitter");
    mount.apply({1, 2 * i + 2, {ShadowViewMutation::DeleteMutation(view)}, {}});
    view.eventEmitter.reset();
    if (storage.live || scene.nodes.contains(view.tag)) throw std::runtime_error("Deleted emitter storage retained");
  }
  puts("EMITTER_STORAGE DELETE REUSE OK");
}

static void checkFramePacing() {
  FramePacing pacing;
  for (int hz : {60, 90, 120, 144}) {
    double period = 1.0 / hz;
    pacing.reset();
    if (pacing.minimumDuration(1, period) || pacing.minimumDuration(1 + period, period) != period)
      throw std::runtime_error("Expected immediate first frame then display cadence");
    if (pacing.minimumDuration(1 + 3 * period, period) || pacing.minimumDuration(1 + 3 * period, period) ||
        pacing.minimumDuration(1, period) || pacing.minimumDuration(2, period))
      throw std::runtime_error("Discontinuous display target delayed a frame");
    if (pacing.minimumDuration(2 + period, period) != period || pacing.minimumDuration(3, 0) ||
        pacing.minimumDuration(3 + period, period) || pacing.minimumDuration(NAN, period) ||
        pacing.minimumDuration(4, INFINITY))
      throw std::runtime_error("Invalid display timing reused a previous target");
  }
  puts("FRAME_PACING REFRESH SKIP DUPLICATE RESET INVALID OK");
}

static void checkLayers() {
  Scene scene;
  auto add = [&](int tag, int parent, uint32_t rgba) {
    auto &node = scene.nodes[tag];
    node.props.kind = 1;
    node.props.affine[0] = node.props.affine[3] = node.props.opacity = 1;
    node.props.layout = {0, 0, 20, 20, 1};
    node.props.style.background_rgba = rgba;
    node.parent = parent;
    scene.nodes.at(parent).children.push_back(tag);
  };
  add(2, 1, 0xff0000ff);
  add(3, 2, 0x0000ffff);
  auto &layer = scene.nodes.at(2).props;
  layer.style.clip = 1;
  SkBitmap pixels;
  pixels.allocN32Pixels(100, 100);
  SkCanvas canvas(pixels);
  scene.paint(canvas);
  scene.paint(canvas);
  layer.affine[4] = 24;
  scene.paint(canvas);
  if (!scene.layers.hits || pixels.getColor(8, 8) != SK_ColorWHITE || pixels.getColor(32, 8) != SK_ColorBLUE)
    throw std::runtime_error("Cached layer did not move");
  auto bytes = scene.layers.residentBytes();
  canvas.scale(2, 2);
  scene.paint(canvas);
  scene.paint(canvas);
  if (!bytes || scene.layers.residentBytes() != 4 * bytes || pixels.getColor(64, 16) != SK_ColorBLUE)
    throw std::runtime_error("Layer scale mismatch");
  scene.nodes.at(3).props.style.background_rgba = 0x00ff00ff;
  scene.paint(canvas);
  if (pixels.getColor(64, 16) != SK_ColorGREEN) throw std::runtime_error("Stale child pixels");
  scene.paint(canvas);
  scene.nodes.at(1).children.clear();
  scene.paint(canvas);
  if (scene.layers.residentBytes()) throw std::runtime_error("Detached layer retained");
  puts("LAYER_CACHE MOVE SCALE RECOLOR EVICT OK");
}

static void checkDirectViewport() {
  Scene scene;
  auto &background = scene.nodes[2];
  scene.nodes.at(1).children = {2};
  background.children = {3};
  auto &box = scene.nodes[3];
  for (auto *node : {&background, &box}) {
    node->props.kind = 1;
    node->props.affine[0] = node->props.affine[3] = node->props.opacity = 1;
  }
  background.props.layout = {0, 0, 161, 121, 1};
  background.props.style.background_rgba = 0xffffffff;
  box.props.layout = {64.5f, 52.25f, 32, 16, 1};
  box.props.style.background_rgba = 0x112233ff;
  auto check = [&](int scale, bool compact) {
    auto size = SkISize::Make(161 * scale, 121 * scale);
    auto rect = Compositor::directViewport(scene, size, scale);
    if (compact == (rect == SkIRect::MakeSize(size)) || rect.left() + rect.right() != size.width() ||
        rect.top() + rect.bottom() != size.height()) throw std::runtime_error("Invalid direct viewport");
    SkBitmap full, reduced;
    full.allocN32Pixels(size.width(), size.height());
    reduced.allocN32Pixels(rect.width(), rect.height());
    SkCanvas a(full), b(reduced);
    a.scale(scale, scale);
    b.translate(-rect.left(), -rect.top());
    b.scale(scale, scale);
    scene.paint(a);
    scene.paint(b);
    for (int y = 0; y < size.height(); ++y) for (int x = 0; x < size.width(); ++x) {
      auto pixel = rect.contains(x, y) ? reduced.getColor(x - rect.left(), y - rect.top()) : SK_ColorWHITE;
      if (pixel != full.getColor(x, y)) throw std::runtime_error("Direct viewport clipped visible pixels");
    }
  };
  check(1, true);
  check(2, true);
  box.props.affine[4] = -64;
  check(2, true);
  box.props.affine[5] = -52;
  check(2, false);
  box.props.screen_hidden = 1;
  check(2, true);
  box.props.screen_hidden = 0;
  background.props.style.background_rgba = 0x887766ff;
  check(2, false);
  background.props.style.background_rgba = 0xffffffff;
  background.props.kind = 5;
  background.props.layout = {65, 48, 30, 24, 1};
  background.offset = 5;
  check(2, true);
  puts("DIRECT_VIEWPORT CENTER ODD SCALE TRANSLATE HIDE BACKGROUND SCROLL PIXEL_PARITY OK");
}

static void checkTextRecording() {
  Scene scene;
  std::string label = "서울역 ABC";
  fb_mutation text{.op = 1, .kind = 2, .tag = 2, .text_len = uint32_t(label.size()), .generation = 1,
                   .layout = {100, 80, 100, 30, 2},
                   .style = {.text_rgba = 0xff0000ff, .font_size = 16, .content_x = 3, .content_width = 96},
                   .affine = {1, 0, 0, 1}, .opacity = 1};
  fb_batch batch{.abi_version = 19, .surface = 1, .items = &text, .count = 1,
                 .payload = reinterpret_cast<const uint8_t *>(label.data()), .byte_len = text.text_len};
  scene.apply(batch);
  scene.nodes.at(1).children = {2};
  Scene copy;
  copy.nodes = scene.nodes;
  auto picture = copy.nodes.at(2).paragraph.get();
  if (!picture || picture != scene.nodes.at(2).paragraph.get()) throw std::runtime_error("Unshared text recording");
  text.op = 16;
  text.style.text_rgba = 0x0000ffff;
  scene.apply(batch);
  auto check = [](Scene &s, bool red) {
    auto bounds = Compositor::directViewport(s, SkISize::Make(600, 400), 2);
    if (bounds.height() > 140) throw std::runtime_error("Text viewport retained wide margins");
    SkBitmap pixels;
    pixels.allocN32Pixels(600, 400);
    SkCanvas canvas(pixels);
    canvas.scale(2, 2);
    s.paint(canvas);
    int ink = 0;
    for (int y = 0; y < 400; ++y) for (int x = 0; x < 600; ++x) {
      auto color = pixels.getColor(x, y);
      if (color == SK_ColorWHITE) continue;
      if (!bounds.contains(x, y) || (SkColorGetR(color) > SkColorGetB(color)) != red)
        throw std::runtime_error("Incorrect recording color or bounds");
      ++ink;
    }
    if (ink < 100) throw std::runtime_error("Missing text pixels");
  };
  check(copy, true);
  check(scene, false);
  puts("TEXT_RECORDING SHARE UPDATE COLOR INK_BOUNDS OK");
}

static void checkCompositor() {
  Scene scene;
  auto add = [&](int tag, int parent, float x, float y, float width, float height, uint32_t color) -> Scene::Node & {
    auto &node = scene.nodes[tag];
    node.props.kind = 1;
    node.props.layout = {x, y, width, height, 1};
    node.props.style.background_rgba = color;
    node.props.affine[0] = node.props.affine[3] = node.props.opacity = 1;
    node.parent = parent;
    scene.nodes.at(parent).children.push_back(tag);
    scene.changed(tag);
    return node;
  };
  add(2, 1, 0, 0, 160, 120, 0x122334ff);
  auto &group = add(3, 1, 4, 5, 10, 10, 0x0000ffff);
  add(4, 3, 15, 10, 12, 14, 0xff0000ff);
  add(5, 1, 8, 5, 130, 25, 0x00ff0090);
  auto &scroll = add(6, 1, 10, 60, 60, 45, 0xaaaaaaff);
  scroll.props.kind = 5;
  add(7, 6, 0, 0, 60, 180, 0x112233ff);
  add(8, 7, 0, 60, 60, 20, 0xaaaaccff);
  auto &cached = add(9, 1, 90.25f, 65, 45, 35, 0xffcc00ff);
  cached.props.style.clip = 1;
  auto &tile = add(10, 9, 12, 10, 12, 10, 0x008877ff);
  Compositor compositor;
  Scene reference;
  auto compare = [&](float scale = 1, int width = 160) {
    SkBitmap actual, expected;
    actual.allocN32Pixels(width * scale, 120 * scale);
    expected.allocN32Pixels(width * scale, 120 * scale);
    actual.eraseColor(SK_ColorMAGENTA);
    auto target = SkSurfaces::WrapPixels(actual.pixmap());
    compositor.compose(scene, *target, scale);
    SkCanvas full(expected);
    full.scale(scale, scale);
    reference.nodes = scene.nodes;
    reference.paint(full);
    for (int y = 0; y < actual.height(); ++y) for (int x = 0; x < actual.width(); ++x)
      if (actual.getColor(x, y) != expected.getColor(x, y)) throw std::runtime_error("Compositor pixel mismatch");
  };
  compare();
  group.props.affine[4] = 1;
  scene.changed(3);
  compare();
  cached.props.affine[4] = 1;
  scene.changed(9);
  compare();
  tile.props.style.background_rgba = 0x00ff88ff;
  scene.changed(10);
  compare();
  cached.props.affine[4] = 2;
  scene.changed(9);
  compare();
  compare();
  if (!compositor.lastDamage().isEmpty()) throw std::runtime_error("Repainted unchanged scene");
  group.props.affine[4] = 100;
  scene.changed(3);
  compare();
  const auto &damage = compositor.lastDamage();
  if (!damage.contains(22, 20) || !damage.contains(122, 20) || damage.contains(70, 20))
    throw std::runtime_error("Expected disjoint old and new subtree damage");
  group.props.opacity = 0.5f;
  group.props.affine[0] = group.props.affine[3] = 1.25f;
  scene.changed(3);
  compare();
  group.props.screen_hidden = 1;
  scene.changed(3);
  compare();
  group.props.screen_hidden = 0;
  scene.changed(3);
  compare();
  scene.setOffset(6, 50);
  compare();
  if (damage.contains(20, 20) || !damage.contains(20, 74)) throw std::runtime_error("Expected scroll viewport damage");
  scene.nodes.at(3).children.clear();
  scene.nodes.erase(4);
  scene.changed(3);
  compare();
  compare(2);
  if (!damage.contains(SkIRect::MakeWH(320, 240))) throw std::runtime_error("Scale did not reset backing");
  compare(2, 180);
  if (!damage.contains(SkIRect::MakeWH(360, 240))) throw std::runtime_error("Resize did not reset backing");
  puts("COMPOSITOR RETAINED FRACTIONAL_CACHE DISJOINT OVERFLOW ALPHA OCCLUSION HIDE SCROLL DELETE SCALE RESIZE PIXEL_PARITY OK");
}

static void checkGestures() {
  FrameBridge bridge;
  auto window = bridge.window();
  auto &nodes = window->scene.nodes;
  auto add = [&](int tag, int parent, int kind, float width, float height) -> Scene::Node & {
    auto &node = nodes[tag];
    node.parent = parent;
    node.props.kind = kind;
    node.props.generation = tag;
    node.props.affine[0] = node.props.affine[3] = 1;
    node.props.layout = {0, 0, width, height, 1};
    nodes.at(parent).children.push_back(tag);
    return node;
  };
  auto &outer = add(2, 1, 5, 200, 200);
  add(3, 2, 1, 200, 600);
  auto &inner = add(4, 3, 5, 200, 100);
  add(5, 4, 1, 400, 140);
  window->pointer(100, 90, true, 1);
  window->drag(100, 86, 1.01);
  if (inner.offset) throw std::runtime_error("Tap became a drag");
  window->drag(100, 20, 1.04);
  if (inner.offset != 40 || outer.offset != 30) throw std::runtime_error("Nested drag lost remaining distance");
  window->pointer(100, 20, false, 1.05);
  window->tick(1.12);
  if (outer.offset <= 30 || inner.offset != 40) throw std::runtime_error("Nested fling stopped");
  window->cancelGesture();
  auto stopped = outer.offset;
  window->tick(2);
  if (outer.offset != stopped) throw std::runtime_error("Cancelled fling moved");
  outer.offset = inner.offset = 0;
  inner.props.horizontal = 1;
  window->pointer(150, 70, true, 3);
  window->drag(90, 65, 3.05);
  window->pointer(90, 65, false, 3.06);
  window->tick(3.12);
  if (inner.offset <= 60 || outer.offset) throw std::runtime_error("Horizontal lock failed");
  ++inner.props.generation;
  inner.offset = 0;
  window->tick(3.2);
  if (inner.offset) throw std::runtime_error("Fling followed a recycled tag");
  window->pointer(100, 90, true, 4);
  window->drag(100, 50, 4.04);
  window->pointer(100, 50, false, 4.3);
  window->tick(5);
  if (outer.offset != 40 || inner.offset) throw std::runtime_error("Paused drag gained momentum");
  puts("GESTURE SLOP AXIS_LOCK NESTED_HANDOFF INTERRUPT RECYCLED_TAG PAUSE OK");
}

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  try {
    checkLayers();
    checkFramePacing();
    checkEmitterLifetime();
    checkDirectViewport();
    checkTextRecording();
    checkCompositor();
    checkGestures();
    Host host(argv[1], argv[2], "Nested", 400, 240, 2);
    auto check = [&](int width, int count) {
      const bool odd = count % 2 != 0;
      const auto label = std::to_string(width) + ": " + std::to_string(count);
      host.tick();
      SkBitmap pixels;
      pixels.allocN32Pixels(width, 240);
      SkCanvas canvas(pixels);
      host.scene.paint(canvas);
      if (pixels.getColor(width - 30, 50) != (odd ? 0xff007f61 : 0xff23486b) || pixels.getColor(5, 5) != SK_ColorWHITE)
        throw std::runtime_error("Unexpected button pixels");
      if (pixels.getColor(10, 10) != (odd ? SK_ColorBLACK : SK_ColorWHITE))
        throw std::runtime_error("Late SVG mount or removal failed");
      int ink = 0;
      for (int y = 20; y < 100; ++y)
        for (int x = 25; x < 180; ++x) ink += pixels.getColor(x, y) == SK_ColorWHITE;
      if (ink < 20) throw std::runtime_error("Missing text pixels");
      for (auto &[tag, node] : host.scene.nodes)
        if (node.text == label) return;
      throw std::runtime_error(label);
    };
    check(400, 0);
    auto has = [&](std::string_view label) {
      for (auto &[tag, node] : host.scene.nodes) if (node.text == label) return true;
      return false;
    };
    SkBitmap pixels;
    pixels.allocN32Pixels(400, 240);
    SkCanvas canvas(pixels);
    host.scene.paint(canvas);
    if (!has("2x1") || pixels.getColor(203, 130) != SK_ColorRED || pixels.getColor(236, 130) != SK_ColorBLUE)
      throw std::runtime_error("Image load, size or colors failed");
    int input = 0;
    for (auto &[tag, node] : host.scene.nodes) if (node.props.kind == 6) input = tag;
    if (!input || host.scene.nodes.at(input).placeholder != "Destination") throw std::runtime_error("Missing placeholder");
    host.edit(input, 1, "", 0, 0);
    host.edit(input, 2, "bus 🚆", 6, 6);
    if (host.scene.nodes.at(input).text != "BUS 🚆") throw std::runtime_error("Controlled edit failed");
    host.edit(input, 3, "", 6, 6);
    host.edit(input, 4, "", 6, 6);
    if (!has("Submitted BUS 🚆")) throw std::runtime_error("Submission failed");
    host.resize(640, 240, 2);
    check(640, 0);
    host.pointer(600, 50, true);
    host.pointer(600, 50, false);
    check(640, 1);
    host.pointer(50, 50, true);
    host.pointer(50, 50, false);
    check(640, 2);
    FrameBridge bridge;
    auto window = bridge.window();
    bool tick = false;
    if (!bridge.pump(host, &tick) || !tick) throw std::runtime_error("Missing initial worker tick");
    if (!bridge.pump(host, &tick) || tick) throw std::runtime_error("Microtask follow-up advanced the frame clock");
    window->tick();
    auto &ui = window->scene;
    ui.nodes.at(1).text = "UI-only";
    auto &editor = host.scene.nodes.at(input);
    fb_set_text(&host.scene, 1, editor.props.generation, input, editor.edits, 1, 2, nullptr, 0);
    host.scene.focusRequest = input;
    bridge.pump(host);
    window->edit(input, 5, "", 1, 2);
    window->tick();
    if (ui.focusRequest) throw std::runtime_error("Edit sequence admitted an old patch");
    host.scene.changed(input);
    bridge.pump(host);
    window->tick();
    if (ui.nodes.at(1).text != "UI-only") throw std::runtime_error("Single-node patch replaced the root");
    if (ui.focusRequest != input || ui.nodes.at(input).start != 1 || ui.nodes.at(input).end != 2)
      throw std::runtime_error("Merged patch lost focus or selection");
    ui.focusRequest.reset();
    host.edit(input, 2, "van", 3, 3);
    bridge.pump(host);
    host.resize(600, 240, 2);
    bridge.pump(host);
    window->tick();
    if (ui.nodes.at(input).text != "VAN" || ui.nodes.size() != host.scene.nodes.size())
      throw std::runtime_error("Pending patches lost edits");
    Compositor compositor;
    auto compare = [&] {
      SkBitmap worker, display;
      worker.allocN32Pixels(640, 240);
      display.allocN32Pixels(640, 240);
      SkCanvas a(worker);
      host.scene.paint(a);
      display.eraseColor(SK_ColorMAGENTA);
      auto target = SkSurfaces::WrapPixels(display.pixmap());
      compositor.compose(ui, *target, 1);
      for (int y = 0; y < 240; ++y) for (int x = 0; x < 640; ++x)
        if (worker.getColor(x, y) != display.getColor(x, y)) throw std::runtime_error("Delta and full scene pixels differ");
    };
    compare();
    auto edit = [&](uint32_t phase, const char *value) {
      window->edit(input, phase, value, 0, 0);
      bridge.pump(host);
      window->tick();
      compare();
    };
    edit(1, "");
    edit(2, "한글 🚆");
    edit(4, "");
    if (ui.nodes.at(input).text != "한글 🚆" || compositor.lastDamage().contains(2, 2))
      throw std::runtime_error("Expected a local editor redraw");
    host.resize(640, 240, 2);
    bridge.pump(host);
    window->tick();
    for (int i = 0; i < 5000; ++i) window->scroll(60, 160, 0, i % 2 ? -1 : 1);
    window->scroll(60, 160, 0, 50);
    bridge.pump(host);
    window->scroll(60, 160, 0, 100);
    window->tick();
    bool moved = false;
    for (const auto &[tag, node] : window->scene.nodes) {
      if (node.props.kind == 5 && node.offset == 150 && host.scene.nodes.at(tag).offset == 50) moved = true;
    }
    if (!moved) throw std::runtime_error("Scroll waited for JS or rewound on an older snapshot");
    bridge.pump(host);
    window->tick();
    compare();
    bool scrolled = false;
    for (auto &[tag, node] : host.scene.nodes) scrolled |= node.text == "Offset 150";
    if (!scrolled) throw std::runtime_error("Missing scroll event");
    host.pointer(60, 160, true);
    host.pointer(60, 160, false);
    check(640, 3);
    if (!has("No image")) throw std::runtime_error("Missing image error event");
    for (auto &[tag, node] : host.scene.nodes) if (node.image) throw std::runtime_error("Stale image after error");
    bridge.pump(host);
    window->tick();
    compare();
    host.stop();
    bridge.pump(host);
    window->tick();
    if (ui.nodes.size() != 1 || !ui.nodes.at(1).children.empty()) throw std::runtime_error("Deleted UI nodes retained");
    compare();
    int workers = 0, displays = 0;
    auto wake = [&] { ++displays; };
    bridge.listen([&] { ++workers; });
    bridge.pump(host);
    window->tick();
    if (!window->suspend(wake)) throw std::runtime_error("Idle bridge was not suspendable");
    bridge.requestFrame();
    bridge.requestFrame();
    if (displays != 1 || window->suspend(wake)) throw std::runtime_error("Lost or duplicate display wake");
    window->tick();
    if (workers != 2 || window->suspend(wake)) throw std::runtime_error("Lost worker tick");
    if (!bridge.pump(host, &tick) || !tick) throw std::runtime_error("Worker missed requested tick");
    window->tick();
    if (!window->suspend(wake)) throw std::runtime_error("Worker left frame clock running");
    bridge.requestWork();
    bridge.pump(host, &tick);
    if (tick || displays != 1 || workers != 3) throw std::runtime_error("Worker task advanced the display");
    window->stop();
    if (workers != 4) throw std::runtime_error("Suspended worker missed close");
    if (bridge.pump(host)) throw std::runtime_error("Frame bridge still running after close");
    puts("DELTA MERGE EDIT_ORDER FOCUS SELECTION UNCHANGED PARTIAL_TEXT_IMAGE PIXEL_PARITY SCROLL_COALESCE DELETE OK");
    puts("FABRIC_CPP SKIA_PIXELS IMAGE TEXT_INPUT RESIZE PRESSABLE SCROLL UI_SCROLL_NO_JS UNMOUNT OK");
    return 0;
  } catch (const std::exception &e) {
    fprintf(stderr, "%s\n", e.what());
    return 1;
  }
}
