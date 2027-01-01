#include "host.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <utility>

namespace {
float limit(const fb_scroll &event, bool horizontal) {
  return horizontal ? event.content_width - event.width : event.content_height - event.height;
}
constexpr double duration = 0.36;
}

double WindowHost::seconds() {
  return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

bool WindowHost::current(const Target &target, bool programmatic) const {
  auto it = scene.nodes.find(target.tag);
  if (it == scene.nodes.end()) return false;
  auto &p = it->second.props;
  if (p.generation != target.generation || p.kind != 5 || (!programmatic && p.scroll_disabled) || bool(p.horizontal) != target.horizontal)
    return false;
  while (it->first != 1) {
    if (it->second.props.screen_hidden || (!programmatic && it->second.props.pointer_events == 1)) return false;
    it = scene.nodes.find(it->second.parent);
    if (it == scene.nodes.end()) return false;
  }
  return true;
}

void WindowHost::pointer(float x, float y, bool down, double time) {
  if (down) {
    cancelGesture();
    auto hit = scene.hit(x, y);
    pan.emplace(x, y, time);
    for (int tag = hit ? hit->tag : 1; tag != 1; tag = scene.nodes.at(tag).parent) {
      const auto &p = scene.nodes.at(tag).props;
      if (p.kind == 5 && !p.scroll_disabled && limit(scene.metrics(tag), p.horizontal) > 0)
        pan->chain.push_back({tag, p.generation, bool(p.horizontal)});
    }
    acceptPointer(x, y, true, hit);
  } else if (pan) {
    if (pan->dragging) {
      if (x != pan->x || y != pan->y) drag(x, y, time);
      if (pan) endPan(time, false);
    } else {
      pan.reset();
      acceptPointer(x, y, false, scene.hit(x, y));
    }
  }
}

void WindowHost::drag(float x, float y, double time) {
  if (!pan || pan->chain.empty()) return;
  auto &p = *pan;
  if (std::ranges::any_of(p.chain, [&](const Target &t) { return !current(t); })) return cancelGesture();
  float dx = p.x - x, dy = p.y - y;
  if (!p.dragging) {
    if (std::max(std::abs(dx), std::abs(dy)) < 6) return;
    p.horizontal = std::abs(dx) > std::abs(dy);
    if (std::ranges::none_of(p.chain, [&](const Target &t) { return t.horizontal == p.horizontal; })) return;
    p.dragging = true;
    acceptPointer(x, y, false, {});
  }
  float remaining = p.horizontal ? dx : dy;
  if (!remaining) return;
  float elapsed = float(time - p.time);
  float velocity = 0;
  for (auto &target : p.chain) {
    if (target.horizontal != p.horizontal || !current(target)) continue;
    auto start = scene.metrics(target.tag);
    float from = target.horizontal ? start.x : start.y;
    auto moved = scene.setOffset(target.tag, from + remaining);
    if (!moved) continue;
    float used = (target.horizontal ? moved->x : moved->y) - from;
    if (!target.moved) {
      target.moved = true;
      start.phase = 1;
      dispatchScroll(start);
    }
    dispatchScroll(*moved);
    if (elapsed >= 0 && elapsed <= 0.12f) {
      float speed = std::clamp(used / std::max(elapsed, 0.008f), -3600.f, 3600.f);
      velocity = p.active == target.tag && speed * p.velocity > 0 ? 0.65f * speed + 0.35f * p.velocity : speed;
    }
    p.active = target.tag;
    remaining -= used;
    if (std::abs(remaining) < 0.001f) break;
  }
  p.velocity = velocity;
  p.x = x;
  p.y = y;
  p.time = time;
}

void WindowHost::endPan(double time, bool cancelled) {
  auto p = std::exchange(pan, {});
  if (!p->dragging) return acceptPointer(p->x, p->y, false, {});
  for (const auto &target : p->chain) {
    if (!target.moved || !current(target)) continue;
    auto event = scene.metrics(target.tag);
    auto velocity = !cancelled && p->active == target.tag && time - p->time < 0.1 && std::abs(p->velocity) >= 80
        ? p->velocity : 0.f;
    float from = target.horizontal ? event.x : event.y;
    float to = std::clamp(from + velocity * float(duration / 3), 0.f, limit(event, target.horizontal));
    event.phase = 2;
    (target.horizontal ? event.velocity_x : event.velocity_y) = velocity / 1000;
    (target.horizontal ? event.target_x : event.target_y) = to;
    dispatchScroll(event);
    if (velocity && from != to && current(target)) {
      fling = Fling{target, from, to, time};
      event.phase = 3;
      dispatchScroll(event);
    }
  }
}

#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
void WindowHost::scrollTo(const fb_scroll_command &command) {
  const auto &node = scene.nodes.at(command.tag);
  Target target{command.tag, command.generation, bool(node.props.horizontal)};
  if (!current(target, true)) return;
  auto event = scene.metrics(command.tag);
  const float maximum = limit(event, target.horizontal);
  float to = command.action == 1 ? maximum : target.horizontal ? command.x : command.y;
  to = std::clamp(to, 0.f, maximum);
  if (fling && (fling->target.tag == command.tag || command.animated)) {
    if (current(fling->target, fling->programmatic)) {
      auto end = scene.metrics(fling->target.tag);
      end.phase = 4;
      scene.scrollEvents.push_back(end);
    }
    fling.reset();
  }
  if (to == node.offset) return;
  if (command.animated) {
    fling = Fling{target, node.offset, to, seconds(), true};
    event.phase = 3;
    scene.scrollEvents.push_back(event);
  } else if (auto applied = scene.setOffset(command.tag, to, true)) scene.scrollEvents.push_back(*applied);
}
#endif

void WindowHost::endFling() {
  auto ended = std::exchange(fling, {});
  auto target = ended->target;
  if (!current(target, ended->programmatic)) return;
  auto event = scene.metrics(target.tag);
  event.phase = 4;
  dispatchScroll(event);
}

void WindowHost::cancelGesture() {
  if (pan) endPan(0, true);
  if (fling) endFling();
}

void WindowHost::scroll(float x, float y, float dx, float dy) {
  cancelGesture();
  for (const auto &event : scene.scroll(x, y, dx, dy)) dispatchScroll(event);
}

void WindowHost::tick(double time) {
  update();
  if (!fling) return;
  auto f = *fling;
  if (!current(f.target, f.programmatic)) return endFling();
  float remaining = std::clamp(float(1 - (time - f.start) / duration), 0.f, 1.f);
  float next = f.to + (f.from - f.to) * remaining * remaining * remaining;
  if (auto event = scene.setOffset(f.target.tag, next, f.programmatic)) dispatchScroll(*event);
  if (remaining == 0 && fling && fling->start == f.start) endFling();
}
