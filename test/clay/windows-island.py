import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile

if len(sys.argv) != 2:
    sys.exit('Usage: python3 test/clay/windows-island.py <RN Windows app>')
root = Path(__file__).resolve().parents[2]
rust = root/'runtime/rust'
sp.run(['cargo', 'build', '--locked', '--manifest-path', rust/'Cargo.toml', '--target-dir', rust/'target',
        '-p', 'unikit-fabric-desktop'], check=True)
manifest = json.loads(sp.check_output(['node', root/'src/fabric-desktop.mjs', 'windows', sys.argv[1]]))
island = next(Path(f['replacement']) for f in manifest['files'] if Path(f['replacement']).name == 'ReactNativeIsland.cpp')
try:
    source = island.read_text()
    start = source.index('void ReactNativeIsland::UninitRootView()')
    uninit = source[start:source.index('\n}', start) + 2]
    declarations = (island.parent/'UniKitScene.h').read_text()
finally:
    shutil.rmtree(island.parent)

with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    (out/'UniKitScene.h').write_text(declarations)
    (out/'island.cpp').write_text('''
#include "UniKitScene.h"
#include <cassert>
#include <cstdint>
#include <cstddef>
#include <memory>
namespace facebook::react { using SurfaceId = int32_t; }
namespace winrt::Microsoft::ReactNative {
  enum class LoadingState { Loaded, HasError };
  using ReactPropertyBag = int;
}
namespace Microsoft::ReactNative {
  struct FabricUIManager {
    int stops = 0;
    static auto FromProperties(int) {
      static auto manager = std::make_shared<FabricUIManager>();
      return manager;
    }
    void stopSurface(int tag) {
      ++stops;
      unikit::unikit_desktop_detach(this, tag);
    }
  };
}
struct Context {
  bool error;
  int Properties() { return 0; }
  Context &Handle() { return *this; }
  auto LoadingState() { return error ? winrt::Microsoft::ReactNative::LoadingState::HasError : winrt::Microsoft::ReactNative::LoadingState::Loaded; }
  void operator=(std::nullptr_t) { error = false; }
};
struct ReactNativeIsland {
  Context m_context;
  int m_rootTag;
  bool m_isInitialized = true, m_isJSViewAttached = true;
  void *m_reactViewOptions = nullptr;
  int RootTag() { return m_rootTag; }
  void UninitRootView() noexcept;
};
''' + uninit + '''
int main() {
  auto manager = Microsoft::ReactNative::FabricUIManager::FromProperties(0);
  auto mounted = [&](int tag) { return unikit::unikit_desktop_mount(manager.get(), tag, nullptr, 0); };
  for (int tag : {1, 11}) unikit::unikit_desktop_attach(manager.get(), tag);
  assert(mounted(1) && mounted(11));
  ReactNativeIsland failed{{true}, 1}, healthy{{false}, 11};
  failed.UninitRootView();
  assert(!mounted(1) && mounted(11) && manager->stops == 0);
  unikit::unikit_desktop_attach(manager.get(), 1);
  healthy.UninitRootView();
  assert(mounted(1) && !mounted(11) && manager->stops == 1);
  unikit::unikit_desktop_release(manager.get());
  assert(!mounted(1));
}
''')
    sp.run([os.environ.get('CXX', 'c++'), '-std=c++20', out/'island.cpp', rust/'target/debug/libunikit_fabric_desktop.a',
            '-ldl', '-pthread', '-o', out/'island'], check=True)
    sp.run([out/'island'], check=True)
    print('RNW UninitRootView + Rust: error detach, sibling isolation, reattach and normal stop passed')
