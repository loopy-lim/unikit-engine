#pragma once

#include "UniKitFrames.h"
#include <AutoDraw.h>
#include <cmath>
#include <d2d1_1helper.h>
#include <winrt/Microsoft.UI.Composition.h>
#include <winrt/Windows.Graphics.DirectX.h>

namespace unikit {
namespace composition = winrt::Microsoft::UI::Composition;
namespace rnw = winrt::Microsoft::ReactNative::Composition::Experimental;

struct NativeLayer {
  rnw::ICompositionContext context{nullptr};
  composition::ContainerVisual root{nullptr};
  composition::SpriteVisual overlay{nullptr};

  NativeLayer(const rnw::ICompositionContext &ctx, const composition::Visual &visual)
      : context(ctx), root(visual.try_as<composition::ContainerVisual>()) {}

  ~NativeLayer() { detach(); }
  void detach() noexcept {
    try {
      if (overlay && overlay.Parent() == root) root.Children().Remove(overlay);
    } catch (const winrt::hresult_error &) {
      ::OutputDebugStringW(L"UniKit: Composition root closed during detach\n");
    }
    overlay = nullptr;
  }

  void present(const uint32_t *pixels, size_t width, size_t height) noexcept {
    if (!root || !context) return;
    try {
      if (overlay) overlay.Brush(nullptr);
      auto size = root.Size();
      if (!pixels || !width || !height || width > 16384 || height > 16384 ||
          std::abs(size.x - static_cast<float>(width)) >= 1 ||
          std::abs(size.y - static_cast<float>(height)) >= 1) return;
      using namespace winrt::Windows::Graphics::DirectX;
      auto brush = context.CreateDrawingSurfaceBrush({static_cast<float>(width), static_cast<float>(height)},
          DirectXPixelFormat::B8G8R8A8UIntNormalized, DirectXAlphaMode::Premultiplied);
      POINT offset{};
      {
        ::Microsoft::ReactNative::Composition::AutoDrawDrawingSurface draw(brush, 1.f, &offset);
        auto dc = draw.GetRenderTarget();
        if (!dc) return;
        const auto format = D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED);
        const auto properties = D2D1::BitmapProperties1(D2D1_BITMAP_OPTIONS_NONE, format);
        winrt::com_ptr<ID2D1Bitmap1> bitmap;
        winrt::check_hresult(dc->CreateBitmap(D2D1::SizeU(static_cast<UINT32>(width), static_cast<UINT32>(height)),
            pixels, static_cast<UINT32>(width * sizeof(uint32_t)), &properties, bitmap.put()));
        auto bounds = D2D1::RectF(static_cast<float>(offset.x), static_cast<float>(offset.y),
            static_cast<float>(offset.x) + static_cast<float>(width), static_cast<float>(offset.y) + static_cast<float>(height));
        dc->Clear(D2D1::ColorF(0.f, 0.f, 0.f, 0.f));
        dc->DrawBitmap(bitmap.get(), &bounds, 1.f, D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR, nullptr, nullptr);
      }
      if (!overlay) {
        auto sprite = root.Compositor().CreateSpriteVisual();
        root.Children().InsertAtTop(sprite);
        overlay = sprite;
      }
      overlay.Size(size);
      overlay.Brush(rnw::MicrosoftCompositionContextHelper::InnerBrush(brush));
    } catch (const winrt::hresult_error &) {
      ::OutputDebugStringW(L"UniKit: unable to present Composition frame\n");
    }
  }
};
}
