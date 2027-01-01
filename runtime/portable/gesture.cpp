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
      const auto &node = scene.nodes.at(tag);
      const auto &p = node.props;
      if (p.kind == 14 && !pan->refreshTag) pan->refreshTag = tag;
      if (p.kind == 5 && !p.scroll_disabled) {
        if (!pan->refreshTag) {
          for (int child : node.children) {
            auto cit = scene.nodes.find(child);
            if (cit != scene.nodes.end() && cit->second.props.kind == 14) {
              pan->refreshTag = child;
              break;
            }
          }
        }
        if (limit(scene.metrics(tag), p.horizontal) > 0) {
#ifndef UNIKIT_CLAY
          if (!pan->scrollbarTag && p.indicator_rgba) {
            if (auto box = scene.frame(tag)) {
              float lx = x - box->x, ly = y - box->y;
              float trackStart = 0, trackSpan = 0, thumbStart = 0, thumbLen = 0, lim = 0;
              if (scene.scrollbarGeometry(tag, trackStart, trackSpan, thumbStart, thumbLen, lim)) {
                bool horiz = p.horizontal != 0;
                bool onBar = horiz ? (ly >= box->height - 10.f && ly <= box->height && lx >= trackStart && lx <= trackStart + trackSpan)
                                   : (lx >= box->width - 10.f && lx <= box->width && ly >= trackStart && ly <= trackStart + trackSpan);
                if (onBar) {
                  float pos = horiz ? lx : ly;
                  pan->scrollbarTag = tag;
                  pan->horizontal = horiz;
                  pan->dragging = true;
                  if (pos >= thumbStart && pos <= thumbStart + thumbLen) {
                    pan->scrollbarGrabOffset = pos - thumbStart;
                  } else {
                    pan->scrollbarGrabOffset = thumbLen * 0.5f;
                    float frac = std::clamp((pos - trackStart - pan->scrollbarGrabOffset) / std::max(1.f, trackSpan - thumbLen), 0.f, 1.f);
                    if (auto moved = scene.setOffset(tag, frac * lim)) dispatchScroll(*moved);
                  }
                  return;
                }
              }
            }
          }
#endif
          pan->chain.push_back({tag, p.generation, bool(p.horizontal)});
        }
      }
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
  if (!pan) return;
  auto &p = *pan;
#ifndef UNIKIT_CLAY
  if (p.scrollbarTag) {
    auto it = scene.nodes.find(p.scrollbarTag);
    if (it == scene.nodes.end() || it->second.props.kind != 5) return cancelGesture();
    if (auto box = scene.frame(p.scrollbarTag)) {
      float trackStart = 0, trackSpan = 0, thumbStart = 0, thumbLen = 0, lim = 0;
      if (scene.scrollbarGeometry(p.scrollbarTag, trackStart, trackSpan, thumbStart, thumbLen, lim)) {
        float pos = p.horizontal ? (x - box->x) : (y - box->y);
        float frac = std::clamp((pos - trackStart - p.scrollbarGrabOffset) / std::max(1.f, trackSpan - thumbLen), 0.f, 1.f);
        if (auto moved = scene.setOffset(p.scrollbarTag, frac * lim)) dispatchScroll(*moved);
      }
    }
    p.x = x;
    p.y = y;
    p.time = time;
    return;
  }
#endif
  if (p.chain.empty() && !p.refreshTag) return;
  if (!p.chain.empty() && std::ranges::any_of(p.chain, [&](const Target &t) { return !current(t); })) return cancelGesture();
  float dx = p.x - x, dy = p.y - y;
  if (!p.dragging) {
    if (std::max(std::abs(dx), std::abs(dy)) < 6) return;
    p.horizontal = std::abs(dx) > std::abs(dy);
    bool canScroll = std::ranges::any_of(p.chain, [&](const Target &t) { return t.horizontal == p.horizontal; });
    bool canPull = !p.horizontal && dy < 0 && p.refreshTag != 0;
    if (!canScroll && !canPull) return;
    p.dragging = true;
    acceptPointer(x, y, false, {});
  }
  float remaining = p.horizontal ? dx : dy;
  if (!remaining) return;
  if (!p.horizontal && p.refreshTag) {
    auto rit = scene.nodes.find(p.refreshTag);
    if (rit != scene.nodes.end() && rit->second.props.kind == 14 && !rit->second.refreshing) {
      if (rit->second.pullDistance > 0 && remaining > 0) {
        float used = std::min(rit->second.pullDistance, remaining);
        rit->second.pullDistance -= used;
        remaining -= used;
        scene.changed(p.refreshTag);
        if (std::abs(remaining) < 0.001f) {
          p.x = x;
          p.y = y;
          p.time = time;
          return;
        }
      } else if (remaining < 0) {
        bool atTop = true;
        for (const auto &target : p.chain) {
          if (!target.horizontal && scene.nodes.contains(target.tag) && scene.nodes.at(target.tag).offset > 0.5f) {
            atTop = false;
            break;
          }
        }
        if (atTop) {
          rit->second.pullDistance = std::clamp(rit->second.pullDistance - remaining, 0.f, 96.f);
          scene.changed(p.refreshTag);
          p.x = x;
          p.y = y;
          p.time = time;
          return;
        }
      }
    }
  }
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
  if (p->scrollbarTag) return;
  if (p->refreshTag) {
    auto rit = scene.nodes.find(p->refreshTag);
    if (rit != scene.nodes.end() && rit->second.props.kind == 14) {
      float pulled = std::exchange(rit->second.pullDistance, 0.f);
      if (!cancelled && pulled >= 48.f && !rit->second.refreshing) {
        rit->second.refreshing = true;
        scene.changed(p->refreshTag);
        dispatchRefresh(p->refreshTag);
      } else if (pulled > 0) {
        scene.changed(p->refreshTag);
      }
    }
  }
  if (!p->dragging) return acceptPointer(p->x, p->y, false, {});
  for (const auto &target : p->chain) {
    if (!target.moved || !current(target)) continue;
    auto event = scene.metrics(target.tag);
    auto velocity = !cancelled && p->active == target.tag && time - p->time < 0.1 && std::abs(p->velocity) >= 80
        ? p->velocity : 0.f;
    float from = target.horizontal ? event.x : event.y;
    float projected = std::clamp(from + velocity * float(duration / 3), 0.f, limit(event, target.horizontal));
    float to = scene.snapTarget(target.tag, projected, from, velocity);
    event.phase = 2;
    (target.horizontal ? event.velocity_x : event.velocity_y) = velocity / 1000;
    (target.horizontal ? event.target_x : event.target_y) = to;
    dispatchScroll(event);
    if (!cancelled && from != to && current(target)) {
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
