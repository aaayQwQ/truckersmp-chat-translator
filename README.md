# TruckersMP Chat Translator

Lightweight Windows prototype for translating the local TruckersMP chat feed into another language.

## Current implementation

- Watches the local daily chat files under Documents/ETS2MP/logs or Documents/ATSMP/logs.
- Reads appended bytes only; existing chat history is not replayed at startup.
- Calls an OpenAI-compatible Chat Completions endpoint over native Windows WinHTTP/SChannel.
- Keeps translation cache, duplicate fingerprints and queued messages in memory only.
- Displays translations in a small click-through Win32 overlay.
- Optional OCR fallback is available as a separate build target. It uses Windows OCR and GDI screen capture and is intended for windowed/borderless mode.

## Important limitations

- The exact TruckersMP chat-log line format must be confirmed against a real local sample. The default regular expression is a generic Player: message parser and may need adjustment.
- The optional OCR fallback is not a guaranteed replacement for the log source. It may miss messages that disappear between captures and may not capture exclusive-fullscreen output.
- The native application is C++17 and does not currently embed QuickJS or another JavaScript engine. The ES5 rule script is a host-neutral starting point, not an active executable plugin.
- There is no single set of file/network/timer APIs shared by all JavaScript engines. A host adapter is required for each runtime.
- This project targets supported Windows versions. It cannot run on a Pentium 1 or other obsolete platform that cannot run TruckersMP and modern Windows.

## Build

Requirements:
- Windows 10 or later
- Visual Studio 2022 with Desktop development with C++
- CMake 3.20 or later

Run build.bat for the lean 32-bit log-only build. Run build-ocr.bat for the optional OCR build.

## Configuration

Copy or keep config.ini beside the executable. Configure api_base_url, api_key and model. The default API base is https://api.openai.com/v1.

The program appends /chat/completions unless api_base_url already ends with that path. The endpoint must implement the OpenAI Chat Completions request and response format.

The config and script files are kept beside/in the application directory. Runtime cache and message state remain in memory; no translation cache or transcript is written to disk.

## Privacy

Chat messages are sent to the configured translation provider. Do not use a provider unless you are comfortable sending the selected chat text to that service.
