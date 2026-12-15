#include "overlay.hpp"
#include <algorithm>
#include <algorithm>

static constexpr UINT WM_APP_REFRESH = WM_APP + 11;

Overlay::Overlay(const Config& config) : config_(config) {}
Overlay::~Overlay() { if (font_) DeleteObject(font_); }

bool Overlay::Create(HINSTANCE instance) {
    WNDCLASSW wc{};
    wc.lpfnWndProc = Overlay::WndProc;
    wc.hInstance = instance;
    wc.lpszClassName = L"TMPChatTranslatorOverlay";
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = nullptr;
    RegisterClassW(&wc);
    hwnd_ = CreateWindowExW(WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
        wc.lpszClassName, L"TMP Chat Translator", WS_POPUP,
        config_.overlayX, config_.overlayY, config_.overlayWidth, config_.overlayHeight,
        nullptr, nullptr, instance, this);
    if (!hwnd_) return false;
    SetLayeredWindowAttributes(hwnd_, 0, (BYTE)config_.overlayOpacity, LWA_ALPHA);
    font_ = CreateFontW(-config_.fontSize, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
        DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
        DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
    UpdateWindow(hwnd_);
    return true;
}

LRESULT CALLBACK Overlay::WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    Overlay* self = reinterpret_cast<Overlay*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        auto* cs = reinterpret_cast<CREATESTRUCTW*>(lp);
        self = static_cast<Overlay*>(cs->lpCreateParams);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
    }
    return self ? self->HandleMessage(hwnd, msg, wp, lp) : DefWindowProcW(hwnd, msg, wp, lp);
}

LRESULT Overlay::HandleMessage(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_APP_REFRESH: InvalidateRect(hwnd, nullptr, TRUE); return 0;
    case WM_PAINT: {
        PAINTSTRUCT ps{};
        HDC hdc = BeginPaint(hwnd, &ps);
        Render(hdc);
        EndPaint(hwnd, &ps);
        return 0;
    }
    case WM_ERASEBKGND: return 1;
    case WM_DESTROY: hwnd_ = nullptr; return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

void Overlay::Render(HDC hdc) {
    RECT rc{};
    GetClientRect(hwnd_, &rc);
    HBRUSH bg = CreateSolidBrush(RGB(18, 21, 28));
    FillRect(hdc, &rc, bg);
    DeleteObject(bg);
    HFONT oldFont = font_ ? (HFONT)SelectObject(hdc, font_) : nullptr;
    SetBkMode(hdc, TRANSPARENT);
    SetTextColor(hdc, RGB(240, 242, 246));
    std::vector<std::wstring> copy;
    { std::lock_guard<std::mutex> lock(mutex_); copy = lines_; }
    int y = 12;
    const int width = config_.overlayWidth - 24;
    for (const auto& line : copy) {
        RECT measure{12, y, 12 + width, y};
        DrawTextW(hdc, line.c_str(), (int)line.size(), &measure,
            DT_LEFT | DT_TOP | DT_WORDBREAK | DT_NOPREFIX | DT_CALCRECT);
        int measuredHeight = (std::max)(config_.fontSize * 2, measure.bottom - measure.top);
        RECT textRc{12, y, 12 + width, y + measuredHeight + 4};
        DrawTextW(hdc, line.c_str(), (int)line.size(), &textRc,
            DT_LEFT | DT_TOP | DT_WORDBREAK | DT_NOPREFIX);
        y += measuredHeight + 18;
        if (y > config_.overlayHeight) break;
    }
    if (oldFont) SelectObject(hdc, oldFont);
}

void Overlay::ShowMessage(const std::wstring& player, const std::wstring& original, const std::wstring& translated) {
    std::wstring text = L"[" + player + L"]\n" + original + L"\n→ " + translated;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        lines_.insert(lines_.begin(), std::move(text));
        if (lines_.size() > (size_t)config_.maxOverlayMessages) lines_.resize((size_t)config_.maxOverlayMessages);
    }
    if (hwnd_) PostMessageW(hwnd_, WM_APP_REFRESH, 0, 0);
}

void Overlay::ShowStatus(const std::wstring& status) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!lines_.empty() && lines_[0].rfind(L"[STATUS]", 0) == 0) lines_.erase(lines_.begin());
        lines_.insert(lines_.begin(), L"[STATUS] " + status);
        if (lines_.size() > (size_t)config_.maxOverlayMessages) lines_.resize((size_t)config_.maxOverlayMessages);
    }
    if (hwnd_) PostMessageW(hwnd_, WM_APP_REFRESH, 0, 0);
}

void Overlay::RunMessageLoop() {
    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}
