#include "config.hpp"
#include "http_client.hpp"
#include "log_reader.hpp"
#include "overlay.hpp"
#include "ocr_reader.hpp"
#include <windows.h>
#include <atomic>
#include <algorithm>
#include <cwctype>
#include <condition_variable>
#include <deque>
#include <iostream>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <chrono>

static std::atomic<bool> g_running{true};
static DWORD g_mainThreadId = 0;
static BOOL WINAPI ConsoleHandler(DWORD type) {
    if (type == CTRL_C_EVENT || type == CTRL_BREAK_EVENT || type == CTRL_CLOSE_EVENT || type == CTRL_SHUTDOWN_EVENT) {
        g_running = false;
        if (g_mainThreadId) PostThreadMessageW(g_mainThreadId, WM_QUIT, 0, 0);
        return TRUE;
    }
    return FALSE;
}

struct CacheItem {
    std::wstring translated;
    std::chrono::steady_clock::time_point created;
};

static std::wstring Fingerprint(const ChatMessage& m) {
    std::wstring value = m.player + L"\x1f" + m.text;
    std::transform(value.begin(), value.end(), value.begin(), [](wchar_t c) { return (wchar_t)towlower(c); });
    return value;
}

int wmain() {
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleCP(CP_UTF8);
    g_mainThreadId = GetCurrentThreadId();
    SetConsoleCtrlHandler(ConsoleHandler, TRUE);

    const std::wstring configPath = GetExecutableDirectory() + L"\\config.ini";
    Config config = LoadConfig(configPath);
    std::wcout << L"TruckersMP Chat Translator 0.1\n";
    std::wcout << L"Config: " << configPath << L"\n";
    std::wcout << L"Log directory: " << (config.logsDir.empty() ? L"(not found)" : config.logsDir) << L"\n";
    if (config.apiKey.empty() || config.apiKey == L"PUT_YOUR_API_KEY_HERE") {
        std::wcerr << L"[config] Set api_key in config.ini before translating.\n";
    }
#ifndef TMP_ENABLE_OCR
    if (config.ocrEnabled) {
        std::wcerr << L"[ocr] This build has OCR disabled. Rebuild with -DTMP_ENABLE_OCR=ON.\n";
    }
#endif

    Overlay overlay(config);
    if (!overlay.Create(GetModuleHandleW(nullptr))) {
        std::wcerr << L"[overlay] Unable to create overlay window: " << GetLastError() << L"\n";
        return 1;
    }
    overlay.ShowStatus(L"Waiting for TruckersMP chat messages");

    std::mutex queueMutex;
    std::condition_variable queueCv;
    std::deque<ChatMessage> queue;
    std::unordered_map<std::wstring, CacheItem> cache;
    std::unordered_map<std::wstring, std::chrono::steady_clock::time_point> seen;
    std::mutex stateMutex;

    auto enqueueMessage = [&](ChatMessage message) {
        const auto now = std::chrono::steady_clock::now();
        const std::wstring key = Fingerprint(message);
        {
            std::lock_guard<std::mutex> lock(stateMutex);
            auto it = seen.find(key);
            if (it != seen.end() && now - it->second < std::chrono::seconds(5)) return;
            seen[key] = now;
        }
        {
            std::lock_guard<std::mutex> lock(queueMutex);
            if (queue.size() >= 200) queue.pop_front();
            queue.push_back(std::move(message));
        }
        queueCv.notify_one();
    };

    std::thread readerThread([&]() {
        LogReader reader(config);
        auto lastHousekeeping = std::chrono::steady_clock::now();
        while (g_running.load()) {
            reader.Poll([&](ChatMessage message) { enqueueMessage(std::move(message)); });
            const auto housekeepingNow = std::chrono::steady_clock::now();
            if (housekeepingNow - lastHousekeeping >= std::chrono::seconds(config.cacheCleanupIntervalSeconds)) {
                std::lock_guard<std::mutex> lock(stateMutex);
                for (auto it = seen.begin(); it != seen.end();) {
                    if (housekeepingNow - it->second > std::chrono::seconds(10)) it = seen.erase(it);
                    else ++it;
                }
                for (auto it = cache.begin(); it != cache.end();) {
                    if (housekeepingNow - it->second.created > std::chrono::seconds(config.cacheTtlSeconds)) it = cache.erase(it);
                    else ++it;
                }
                lastHousekeeping = housekeepingNow;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(config.pollIntervalMs));
        }
    });

#ifdef TMP_ENABLE_OCR
    std::thread ocrThread;
    if (config.ocrEnabled) {
        ocrThread = std::thread([&]() {
            RunOcrReader(config, [&](ChatMessage message) { enqueueMessage(std::move(message)); }, g_running);
        });
    }
#else
    if (config.ocrEnabled) {
        std::wcerr << L"[ocr] This build has OCR disabled. Rebuild with -DTMP_ENABLE_OCR=ON.\n";
    }
#endif

    std::thread workerThread([&]() {
        auto lastRequest = std::chrono::steady_clock::time_point{};
        while (g_running.load()) {
            ChatMessage message;
            {
                std::unique_lock<std::mutex> lock(queueMutex);
                queueCv.wait_for(lock, std::chrono::milliseconds(250), [&]() { return !queue.empty() || !g_running.load(); });
                if (!g_running.load() && queue.empty()) break;
                if (queue.empty()) continue;
                message = std::move(queue.front());
                queue.pop_front();
            }

            const auto now = std::chrono::steady_clock::now();
            const std::wstring cacheKey = message.text;
            bool cached = false;
            std::wstring cachedText;
            {
                std::lock_guard<std::mutex> lock(stateMutex);
                auto it = cache.find(cacheKey);
                if (it != cache.end()) {
                    if (now - it->second.created <= std::chrono::seconds(config.cacheTtlSeconds)) {
                        cached = true;
                        cachedText = it->second.translated;
                    } else cache.erase(it);
                }
            }
            if (cached) {
                overlay.ShowMessage(message.player, message.text, cachedText);
                continue;
            }

            const auto waitFor = std::chrono::milliseconds(config.minRequestIntervalMs) -
                std::chrono::duration_cast<std::chrono::milliseconds>(now - lastRequest);
            if (lastRequest.time_since_epoch().count() && waitFor.count() > 0)
                std::this_thread::sleep_for(waitFor);

            HttpResult translated = TranslateWithOpenAI(config, message.player, message.text);
            lastRequest = std::chrono::steady_clock::now();
            if (!translated.ok) {
                std::wcerr << L"[translate] " << translated.error << L"\n";
                overlay.ShowStatus(L"Translation failed; check API settings or network");
                continue;
            }
            std::wstring translatedText = Utf8ToWide(translated.body);
            if (translatedText.empty()) continue;
            {
                std::lock_guard<std::mutex> lock(stateMutex);
                cache[cacheKey] = CacheItem{ translatedText, std::chrono::steady_clock::now() };
                if (cache.size() > (size_t)config.cacheMaxItems) {
                    auto oldest = cache.begin();
                    for (auto it = cache.begin(); it != cache.end(); ++it)
                        if (it->second.created < oldest->second.created) oldest = it;
                    cache.erase(oldest);
                }
            }
            overlay.ShowMessage(message.player, message.text, translatedText);
            std::wcout << L"[translated] " << message.player << L": " << message.text << L" => " << translatedText << L"\n";

        }
    });

    std::wcout << L"[ready] Press Ctrl+C to exit.\n";
    MSG msg{};
    while (g_running.load()) {
        BOOL r = GetMessageW(&msg, nullptr, 0, 0);
        if (r <= 0) break;
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    g_running = false;
    queueCv.notify_all();
    if (readerThread.joinable()) readerThread.join();
#ifdef TMP_ENABLE_OCR
    if (ocrThread.joinable()) ocrThread.join();
#endif
    if (workerThread.joinable()) workerThread.join();
    std::wcout << L"[exit] Stopped. No cache or log data was written to disk.\n";
    return 0;
}
