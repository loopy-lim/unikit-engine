from pathlib import Path
import os
import subprocess as sp
import sys
import tempfile

if len(sys.argv) != 2:
    sys.exit('Usage: python3 test/clay/windows-color.py <RN Windows app>')
modules = Path(sys.argv[1]).resolve()/'node_modules'
rn = modules/'react-native/ReactCommon'
rnw = modules/'react-native-windows/Microsoft.ReactNative/Fabric/platform'
bridge = Path(__file__).resolve().parents[2]/'runtime/fabric/desktop'
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    (out/'winrt').mkdir()
    (out/'winrt/Windows.UI.h').write_text('''
#pragma once
namespace winrt::Windows::UI {
struct Color {
  uint8_t A, R, G, B;
  bool operator==(const Color &) const = default;
};
}
''')
    (out/'d2d1_1.h').write_text('''
#pragma once
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>
using COLORREF = uint32_t;
inline COLORREF RGB(uint8_t r, uint8_t g, uint8_t b) { return r | g << 8 | b << 16; }
''')
    (out/'color.cpp').write_text('''
#include "UniKitColor.h"
namespace facebook::react {
winrt::Windows::UI::Color ResolvePlatformColor(const std::vector<std::string> &) {
  return {128, 32, 64, 96};
}
}
int main() {
  using namespace facebook::react;
  if (unikit::rgba(SharedColor{}) != 0) return 1;
  if (unikit::rgba(colorFromRGBA(240, 30, 80, 255)) != 0xf01e50ff) return 2;
  if (unikit::rgba(colorFromRGBA(255, 0, 127, 64)) != 0xff007f40) return 3;
  if (unikit::rgba(Color{{}, {"test"}}) != 0x20406080) return 4;
}
''')
    sp.run([os.environ.get('CXX', 'c++'), '-std=c++20', '-I', out, '-I', rnw, '-I', rn, '-I', bridge,
            rn/'react/renderer/graphics/Color.cpp', rn/'react/renderer/graphics/ColorComponents.cpp',
            out/'color.cpp', '-o', out/'color'], check=True)
    sp.run([out/'color'], check=True)
    print('RN Windows: undefined, opaque, translucent and platform colors passed')
