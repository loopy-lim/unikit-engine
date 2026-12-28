#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>

static HWND window, button;
static int padding, clicked, closing;

static LRESULT CALLBACK handle(HWND hwnd, UINT message, WPARAM w, LPARAM l) {
  switch (message) {
    case WM_SIZE:
      if (button)
        MoveWindow(button, padding, padding, max(0, LOWORD(l) - 2 * padding),
                   max(0, HIWORD(l) - 2 * padding), TRUE);
      return 0;
    case WM_COMMAND:
      if (button && (HWND)l == button && HIWORD(w) == BN_CLICKED) clicked = 1;
      return 0;
    case WM_CLOSE:
      closing = 1;
      return 0;
  }
  return DefWindowProcW(hwnd, message, w, l);
}

static const DWORD style = WS_OVERLAPPEDWINDOW;

__declspec(dllexport) int resize(int width) {
  RECT rect = {0, 0, width, 120};
  return AdjustWindowRect(&rect, style, FALSE) &&
         SetWindowPos(window, NULL, 0, 0, rect.right - rect.left, rect.bottom - rect.top,
                      SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
}

__declspec(dllexport) int open_window(void) {
  WNDCLASSW wc = {.lpfnWndProc = handle, .hInstance = GetModuleHandleW(NULL),
                  .hCursor = LoadCursorW(NULL, MAKEINTRESOURCEW(32512)),
                  .hbrBackground = (HBRUSH)(COLOR_WINDOW + 1), .lpszClassName = L"UniKitCounter"};
  if (!RegisterClassW(&wc)) return 0;
  window = CreateWindowExW(0, wc.lpszClassName, L"UniKit Desktop", style, CW_USEDEFAULT,
                           CW_USEDEFAULT, 0, 0, NULL, NULL, wc.hInstance, NULL);
  return window && resize(320);
}

__declspec(dllexport) int mount(const wchar_t *text, int inset) {
  if (!button) {
    RECT rect;
    if (!GetClientRect(window, &rect)) return 0;
    button = CreateWindowExW(0, L"BUTTON", text, WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
                             inset, inset, rect.right - 2 * inset, rect.bottom - 2 * inset,
                             window, NULL, GetModuleHandleW(NULL), NULL);
    padding = inset;
    return button != NULL;
  }
  return padding == inset && SetWindowTextW(button, text);
}

__declspec(dllexport) int matches(const wchar_t *expected, int width) {
  wchar_t title[64];
  RECT rect;
  if (!GetWindowTextW(button, title, 64) || wcscmp(title, expected) || !GetWindowRect(button, &rect)) return 0;
  MapWindowPoints(NULL, window, (POINT *)&rect, 2);
  return rect.left == 20 && rect.top == 20 && rect.right == width - 20 && rect.bottom == 100;
}

__declspec(dllexport) int next_click(int interactive) {
  clicked = 0;
  if (!interactive) {
    SendMessageW(button, BM_CLICK, 0, 0);
    return clicked;
  }
  ShowWindow(window, SW_SHOW);
  while (!closing && !clicked) {
    MSG msg;
    int status = GetMessageW(&msg, NULL, 0, 0);
    if (status <= 0) return status;
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  return clicked;
}

__declspec(dllexport) int unmount(void) {
  if (!button || !DestroyWindow(button) || IsWindow(button)) return 0;
  button = NULL;
  return 1;
}

__declspec(dllexport) int close_window(void) {
  return !button && DestroyWindow(window) && UnregisterClassW(L"UniKitCounter", GetModuleHandleW(NULL));
}
