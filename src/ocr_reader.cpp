#ifdef TMP_ENABLE_OCR
#include "ocr_reader.hpp"
#include <windows.h>
#include <winrt/base.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Media.Ocr.h>
#include <winrt/Windows.Security.Cryptography.h>
#include <chrono>
#include <cstring>
#include <iostream>
#include <regex>
#include <thread>
#include <vector>

using namespace winrt;
using namespace Windows::Graphics::Imaging;
using namespace Windows::Media::Ocr;
using namespace Windows::Security::Cryptography;

static std::wstring TrimOcr(std::wstring s) {
    size_t a = s.find_first_not_of(L" \t\r\n");
    if (a == std::wstring::npos) return {};
    size_t b = s.find_last_not_of(L" \t\r\n");
    return s.substr(a, b - a + 1);
}

static bool CaptureBgra(int x, int y, int width, int height, std::vector<uint8_t>& pixels) {
    if (width < 1 || height < 1 || width > 4096 || height > 4096) return false;
    HDC screen = GetDC(nullptr);
    if (!screen) return false;
    BITMAPINFO info{};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    void* bits = nullptr;
    HBITMAP bitmap = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
    HDC memory = CreateCompatibleDC(screen);
    if (!bitmap || !memory || !bits) {
        if (bitmap) DeleteObject(bitmap);
        if (memory) DeleteDC(memory);
        ReleaseDC(nullptr, screen);
        return false;
    }
    HGDIOBJ previous = SelectObject(memory, bitmap);
    BOOL copied = BitBlt(memory, 0, 0, width, height, screen, x, y, SRCCOPY | CAPTUREBLT);
    if (copied) {
        const size_t bytes = (size_t)width * (size_t)height * 4;
        pixels.resize(bytes);
        memcpy(pixels.data(), bits, bytes);
    }
    SelectObject(memory, previous);
    DeleteObject(bitmap);
    DeleteDC(memory);
    ReleaseDC(nullptr, screen);
    return copied != FALSE;
}

void RunOcrReader(const Config& config,
                  const std::function<void(ChatMessage)>& callback,
                  const std::atomic<bool>& running) {
    bool apartmentInitialized = false;
    try {
        winrt::init_apartment(winrt::apartment_type::multi_threaded);
        apartmentInitialized = true;
        OcrEngine engine = OcrEngine::TryCreateFromUserProfileLanguages();
        if (!engine) {
            std::wcerr << L"[ocr] Windows OCR engine unavailable. Install a Windows language/handwriting recognition pack or disable OCR.\n";
            winrt::uninit_apartment();
            apartmentInitialized = false;
            return;
        }
        std::wregex lineRegex(config.chatRegex, std::regex::ECMAScript | std::regex::optimize);
        std::wcout << L"[ocr] Screen OCR enabled for rectangle " << config.ocrX << L"," << config.ocrY
                   << L" " << config.ocrWidth << L"x" << config.ocrHeight << L"\n";
        while (running.load()) {
            std::vector<uint8_t> pixels;
            if (CaptureBgra(config.ocrX, config.ocrY, config.ocrWidth, config.ocrHeight, pixels)) {
                winrt::array_view<uint8_t const> pixelView(pixels.data(), pixels.data() + pixels.size());
                auto buffer = CryptographicBuffer::CreateFromByteArray(pixelView);
                SoftwareBitmap bitmap = SoftwareBitmap::CreateCopyFromBuffer(
                    buffer, BitmapPixelFormat::Bgra8, (uint32_t)config.ocrWidth,
                    (uint32_t)config.ocrHeight, BitmapAlphaMode::Ignore);
                OcrResult result = engine.RecognizeAsync(bitmap).get();
                for (const auto& line : result.Lines()) {
                    std::wstring text = TrimOcr(line.Text().c_str());
                    if (text.empty()) continue;
                    std::wsmatch match;
                    if (!std::regex_match(text, match, lineRegex) || match.size() < 3) continue;
                    ChatMessage message;
                    message.player = TrimOcr(match[1].str());
                    message.text = TrimOcr(match[2].str());
                    if (message.player.empty() || message.text.empty()) continue;
                    if (message.text.size() > (size_t)config.maxMessageChars)
                        message.text.resize((size_t)config.maxMessageChars);
                    callback(std::move(message));
                }
            }
            std::this_thread::sleep_for(std::chrono::milliseconds((std::max)(500, config.ocrIntervalMs)));
        }
        if (apartmentInitialized) {
            winrt::uninit_apartment();
            apartmentInitialized = false;
        }
    } catch (const winrt::hresult_error& e) {
        std::wcerr << L"[ocr] Windows OCR failed: " << e.message().c_str() << L"\n";
    } catch (...) {
        std::wcerr << L"[ocr] Unexpected OCR failure.\n";
    }
    if (apartmentInitialized) {
        try { winrt::uninit_apartment(); } catch (...) {}
    }
}

#endif
