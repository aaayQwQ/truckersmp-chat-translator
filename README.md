# TruckersMP Chat Translator

A single-file JavaScript translator for the local TruckersMP chat log.

## Files

- `main.js` — all runtime logic.
- `config.ini` — API, log parsing, caching and local UI settings.

No C++, CMake, compiler, npm package, external JavaScript library, cache file or transcript file is required.

## Recommended runtime: Node.js 12.17+

Node.js mode uses only built-in modules:

- `fs` for incremental chat-log reading.
- `http` / `https` for OpenAI-compatible Chat Completions requests.
- `http` for a local browser translation panel.
- `child_process` only to open the configured local URL in the default browser.

Run from the project directory:

```bat
node main.js
```

OpenAI-compatible API settings are in `config.ini`. The endpoint may be either a base URL such as `https://api.openai.com/v1` or the full `/chat/completions` URL. An empty API key is allowed for local endpoints which do not require authentication. An optional HTTP CONNECT proxy can be set with `api_proxy_url=http://127.0.0.1:10809`; Node.js uses only built-in modules for the tunnel.

The browser panel listens only on `127.0.0.1`; it is not exposed to the LAN. It is a normal local browser window, not a guaranteed always-on-top transparent game overlay.

## TruckersMP log parsing

The parser matches the actual log format:

```text
[Global] [23:53:06] Allak12345 (286): HOW TO GET V8 LED IN SCANIA PLS TELL ME
[Global] [23:54:01] АРБУЗЯ 154 RUS (435): novel3
```

It extracts channel, time, player name, player ID and message. System notices such as connection and kick messages are ignored. The program selects the newest `chat_YYYY_MM_DD_log.txt` file under Documents/ETS2MP/logs or Documents/ATSMP/logs.

If a log already exists when the program starts, it begins at the end of that file and translates only new messages. If the log is created after the program starts, it reads it from the beginning.

## QuickJS 0.17.x

The translation, parsing and cache logic avoids modern JavaScript syntax and third-party modules. Node.js 12.17+ is required because the single file uses dynamic import syntax only for the QuickJS module loader. Run `qjs main.js` from the project directory. The script dynamically imports QuickJS's built-in `std` and `os` modules. The QuickJS build must include quickjs-libc facilities `std.open`, `std.popen`, `os.readdir` and `os.sleep`.

Stock QuickJS does not provide Node's HTTP server, desktop window, or HTTPS client APIs. The QuickJS adapter therefore uses Windows PowerShell for HTTPS and prints translations to the terminal; the local browser panel is available in Node.js mode. The PowerShell adapter passes its encoded request command-line argument to the child process, so the API key is not plaintext but could still be recovered by a process-inspection tool. Prefer Node.js mode on shared or security-sensitive Windows accounts. Some bundled/minimal QuickJS builds omit `std.popen` or other quickjs-libc facilities; those builds cannot use the QuickJS network adapter without a host-provided API.

## Runtime behavior and resource limits

- Translation cache, duplicate tracking, pending requests and the browser feed are memory-only.
- Cache entries expire after `cache_ttl_seconds`; cleanup runs every `cache_cleanup_interval_seconds`.
- Cache size is bounded by `cache_max_items`.
- The queue is bounded by `max_queue_items`.
- The log reader uses incremental reads and bounded line buffers.
- Requests are serialized and rate-limited to avoid flooding the translation API.
- No chat transcript or runtime log is written to disk.

## Compatibility notes

Node.js 12.17+ is the recommended supported runtime. The core parsing and message rules use ES5-era syntax, but host APIs are necessarily runtime-specific. There is no practical way for one JavaScript file to create HTTPS connections, read files and create a desktop/browser UI identically in every JavaScript engine without host adapters.

This project does not claim compatibility with Pentium 1 hardware. TruckersMP itself requires a supported modern Windows/game environment; the script avoids SIMD/GPU requirements and keeps its processing lightweight.

## Privacy

Messages selected for translation are sent to the API endpoint configured by the user. The program binds its browser panel to loopback only. Do not use a translation provider unless you accept sending the selected player chat text to that provider.
