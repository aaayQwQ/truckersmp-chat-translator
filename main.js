/*
 * TruckersMP Chat Translator
 * Single-file runtime: Node.js 12.17+ (full local web overlay) or QuickJS 0.17.x
 * (console mode when std/os and the Windows PowerShell adapter are available).
 *
 * No npm packages. No runtime files are created. Cache, queue and UI messages
 * exist only in memory. Config is read from config.ini beside this script.
 */
(function () {
    "use strict";

    var IS_NODE = typeof process !== "undefined" &&
        process.versions && process.versions.node && typeof require === "function";
    var QJS_STD = typeof std !== "undefined" ? std : null;
    var QJS_OS = typeof os !== "undefined" ? os : null;
    var IS_QJS = !!(QJS_STD && QJS_OS);

    var DEFAULTS = {
        logs_dir: "",
        api_base_url: "https://api.openai.com/v1",
        api_key: "",
        api_proxy_url: "",
        model: "gpt-4o-mini",
        target_language: "简体中文",
        system_prompt: "Translate the TruckersMP chat message into the target language. Preserve player names, numbers, game terms and tone. Return only the translation.",
        request_timeout_ms: "15000",
        min_request_interval_ms: "250",
        poll_interval_ms: "400",
        max_message_chars: "900",
        max_queue_items: "300",
        dedupe_ttl_seconds: "8",
        cache_ttl_seconds: "1800",
        cache_max_items: "800",
        cache_cleanup_interval_seconds: "15",
        overlay_enabled: "true",
        overlay_open_browser: "true",
        overlay_host: "127.0.0.1",
        overlay_port: "18765",
        overlay_max_messages: "120",
        log_file_pattern: "^chat_\\d{4}_\\d{2}_\\d{2}_log\\.txt$",
        chat_regex: "^\\[([^\\]]+)\\]\\s+\\[(\\d{2}:\\d{2}:\\d{2})\\]\\s+(.+?)\\s+\\((\\d+)\\):\\s*(.*)$"
    };

    function trim(s) {
        return String(s === undefined || s === null ? "" : s).replace(/^\s+|\s+$/g, "");
    }

    function parseIni(text) {
        var result = {};
        var lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
        var i, line, p, key, value;
        for (i = 0; i < lines.length; i++) {
            line = trim(lines[i]);
            if (!line || line.charAt(0) === ";" || line.charAt(0) === "#" || line.charAt(0) === "[") {
                continue;
            }
            p = line.indexOf("=");
            if (p < 1) continue;
            key = trim(line.substring(0, p)).toLowerCase();
            value = trim(line.substring(p + 1));
            result[key] = value;
        }
        return result;
    }

    function mergeConfig(parsed) {
        var c = {}, key;
        for (key in DEFAULTS) {
            if (Object.prototype.hasOwnProperty.call(DEFAULTS, key)) c[key] = DEFAULTS[key];
        }
        for (key in parsed) {
            if (Object.prototype.hasOwnProperty.call(parsed, key)) c[key] = parsed[key];
        }
        return c;
    }

    function intValue(c, key, fallback, min, max) {
        var n = parseInt(c[key], 10);
        if (!isFinite(n)) n = fallback;
        if (n < min) n = min;
        if (n > max) n = max;
        return n;
    }

    function boolValue(c, key, fallback) {
        var v = String(c[key] === undefined ? "" : c[key]).toLowerCase();
        if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
        if (v === "0" || v === "false" || v === "no" || v === "off") return false;
        return fallback;
    }

    function normalizeConfig(c) {
        c.request_timeout_ms = intValue(c, "request_timeout_ms", 15000, 1000, 120000);
        c.min_request_interval_ms = intValue(c, "min_request_interval_ms", 250, 0, 60000);
        c.poll_interval_ms = intValue(c, "poll_interval_ms", 400, 150, 10000);
        c.max_message_chars = intValue(c, "max_message_chars", 900, 16, 10000);
        c.max_queue_items = intValue(c, "max_queue_items", 300, 10, 5000);
        c.dedupe_ttl_seconds = intValue(c, "dedupe_ttl_seconds", 8, 1, 600);
        c.cache_ttl_seconds = intValue(c, "cache_ttl_seconds", 1800, 30, 86400);
        c.cache_max_items = intValue(c, "cache_max_items", 800, 10, 100000);
        c.cache_cleanup_interval_seconds = intValue(c, "cache_cleanup_interval_seconds", 15, 1, 300);
        c.overlay_port = intValue(c, "overlay_port", 18765, 1024, 65535);
        c.overlay_max_messages = intValue(c, "overlay_max_messages", 120, 10, 1000);
        c.overlay_enabled = boolValue(c, "overlay_enabled", true);
        c.overlay_open_browser = boolValue(c, "overlay_open_browser", true);
        c.api_base_url = trim(c.api_base_url).replace(/\/+$/, "");
        c.model = trim(c.model);
        c.target_language = trim(c.target_language) || "简体中文";
        c.api_key = trim(c.api_key);
        c.logs_dir = trim(c.logs_dir);
        return c;
    }

    function makeChatRegex(c) {
        try {
            return new RegExp(c.chat_regex);
        } catch (e) {
            throw new Error("Invalid chat_regex in config.ini: " + e.message);
        }
    }

    function parseChatLine(line, regex, maxChars) {
        var m = regex.exec(line);
        if (!m || m.length < 6) return null;
        var text = trim(m[5]);
        if (!text) return null;
        if (text.length > maxChars) text = text.substring(0, maxChars);
        return {
            channel: trim(m[1]),
            time: trim(m[2]),
            player: trim(m[3]),
            player_id: trim(m[4]),
            text: text
        };
    }

    function apiEndpoint(base) {
        if (!base) throw new Error("api_base_url is empty.");
        if (/\/chat\/completions$/i.test(base)) return base;
        return base + "/chat/completions";
    }

    function extractTranslation(data) {
        var content, i, part;
        if (!data || !data.choices || !data.choices.length ||
            !data.choices[0].message) {
            if (data && data.error && data.error.message) {
                throw new Error(String(data.error.message));
            }
            throw new Error("The API response does not contain choices[0].message.");
        }
        content = data.choices[0].message.content;
        if (typeof content === "string") return trim(content);
        if (Object.prototype.toString.call(content) === "[object Array]") {
            var joined = "";
            for (i = 0; i < content.length; i++) {
                part = content[i];
                if (part && typeof part.text === "string") joined += part.text;
            }
            return trim(joined);
        }
        throw new Error("The API returned an unsupported message.content format.");
    }

    function buildRequestBody(c, item) {
        return JSON.stringify({
            model: c.model,
            stream: false,
            messages: [
                {
                    role: "system",
                    content: c.system_prompt + " Target language: " + c.target_language + "."
                },
                {
                    role: "user",
                    content: "Channel: " + item.channel +
                        "\nPlayer: " + item.player + " (" + item.player_id + ")" +
                        "\nMessage: " + item.text
                }
            ]
        });
    }

    function writeLine(text) {
        if (typeof console !== "undefined" && console.log) console.log(text);
        else if (IS_QJS && QJS_STD.out && QJS_STD.out.puts) QJS_STD.out.puts(String(text) + "\n");
    }

    function errorLine(text) {
        if (typeof console !== "undefined" && console.error) console.error(text);
        else if (IS_QJS && QJS_STD.err && QJS_STD.err.puts) QJS_STD.err.puts(String(text) + "\n");
    }

    function cacheKey(item, language) {
        return String(language).toLowerCase() + "\u001f" + item.text;
    }

    function messageFingerprint(item) {
        return (item.channel + "\u001f" + item.player_id + "\u001f" +
            item.time + "\u001f" + item.text).toLowerCase();
    }

    function createState(c) {
        return {
            config: c,
            cache: Object.create(null),
            seen: Object.create(null),
            pending: Object.create(null),
            queue: [],
            messages: [],
            messageSequence: 0,
            active: true,
            lastRequestAt: 0,
            processing: false
        };
    }

    function cacheGet(state, key) {
        var entry = state.cache["$" + key];
        if (!entry) return null;
        if (entry.expires <= Date.now()) {
            delete state.cache["$" + key];
            return null;
        }
        return entry.value;
    }

    function cachePut(state, key, value) {
        var keys, oldestKey = null, oldestTime = Infinity, i, entry;
        state.cache["$" + key] = {
            value: value,
            created: Date.now(),
            expires: Date.now() + state.config.cache_ttl_seconds * 1000
        };
        keys = Object.keys(state.cache);
        if (keys.length > state.config.cache_max_items) {
            for (i = 0; i < keys.length; i++) {
                entry = state.cache[keys[i]];
                if (entry.created < oldestTime) {
                    oldestTime = entry.created;
                    oldestKey = keys[i];
                }
            }
            if (oldestKey !== null) delete state.cache[oldestKey];
        }
    }

    function cleanupMemory(state) {
        var now = Date.now(), keys, i, entry;
        keys = Object.keys(state.cache);
        for (i = 0; i < keys.length; i++) {
            entry = state.cache[keys[i]];
            if (!entry || entry.expires <= now) delete state.cache[keys[i]];
        }
        keys = Object.keys(state.seen);
        for (i = 0; i < keys.length; i++) {
            if (now - state.seen[keys[i]] > state.config.dedupe_ttl_seconds * 1000) {
                delete state.seen[keys[i]];
            }
        }
    }

    function pushUiMessage(state, type, fields) {
        var item = fields || {};
        item.id = ++state.messageSequence;
        item.type = type;
        item.received_at = new Date().toISOString();
        state.messages.push(item);
        while (state.messages.length > state.config.overlay_max_messages) state.messages.shift();
        return item;
    }

    function status(state, text) {
        writeLine("[status] " + text);
        pushUiMessage(state, "status", { text: text });
    }

    function enqueueChat(state, item) {
        var fp = messageFingerprint(item);
        var now = Date.now();
        var key = cacheKey(item, state.config.target_language);
        var cached;
        if (state.seen[fp] && now - state.seen[fp] < state.config.dedupe_ttl_seconds * 1000) {
            return;
        }
        state.seen[fp] = now;

        cached = cacheGet(state, key);
        if (cached !== null) {
            pushUiMessage(state, "chat", {
                channel: item.channel, time: item.time, player: item.player,
                player_id: item.player_id, original: item.text, translated: cached, cached: true
            });
            return;
        }

        if (state.pending["$" + key]) {
            state.pending["$" + key].push(item);
            return;
        }

        if (state.queue.length >= state.config.max_queue_items) {
            var dropped = state.queue.shift();
            if (dropped && dropped.key) {
                delete state.pending["$" + dropped.key];
            }
            status(state, "Translation queue is full; oldest queued message and its pending state were dropped.");
        }
        state.pending["$" + key] = [item];
        state.queue.push({ key: key, item: item });
        processQueue(state);
    }

    function finishTranslation(state, key, translated, err) {
        var group = state.pending["$" + key] || [];
        var i, item;
        delete state.pending["$" + key];
        if (err) {
            errorLine("[translation] " + err);
            status(state, "Translation failed: " + err);
            return;
        }
        cachePut(state, key, translated);
        for (i = 0; i < group.length; i++) {
            item = group[i];
            pushUiMessage(state, "chat", {
                channel: item.channel, time: item.time, player: item.player,
                player_id: item.player_id, original: item.text, translated: translated, cached: false
            });
            writeLine("[" + item.channel + "] " + item.player + " (" + item.player_id + "): " +
                item.text + "\n  => " + translated);
        }
    }

    function processQueue(state) {
        var next, wait, key, body;
        if (state.processing || !state.active || !state.queue.length) return;
        next = state.queue.shift();
        key = next.key;
        state.processing = true;

        wait = state.config.min_request_interval_ms - (Date.now() - state.lastRequestAt);
        if (wait < 0) wait = 0;
        setTimeoutCompat(function () {
            body = buildRequestBody(state.config, next.item);
            state.lastRequestAt = Date.now();
            httpPost(state.config, body, function (err, response) {
                var translated = "";
                if (!err) {
                    try {
                        translated = extractTranslation(response);
                        if (!translated) err = new Error("The translation returned empty text.");
                    } catch (e) {
                        err = e;
                    }
                }
                finishTranslation(state, key, translated, err ? String(err.message || err) : null);
                state.processing = false;
                processQueue(state);
            });
        }, wait);
    }

    function setTimeoutCompat(fn, ms) {
        if (IS_NODE) return require("timers").setTimeout(fn, ms);
        if (IS_QJS && typeof QJS_OS.setTimeout === "function") return QJS_OS.setTimeout(fn, ms);
        throw new Error("This runtime does not provide a timer API.");
    }

    function resolveLogsDirectoryNode(fs, path, osModule, c) {
        var configured = expandEnvironmentNode(c.logs_dir, process.env);
        var candidates, i;
        if (configured) return path.resolve(configured);
        candidates = [
            path.join(osModule.homedir(), "Documents", "ETS2MP", "logs"),
            path.join(osModule.homedir(), "Documents", "ATSMP", "logs"),
            path.join(osModule.homedir(), "My Documents", "ETS2MP", "logs"),
            path.join(osModule.homedir(), "My Documents", "ATSMP", "logs")
        ];
        for (i = 0; i < candidates.length; i++) {
            try {
                if (fs.statSync(candidates[i]).isDirectory()) return candidates[i];
            } catch (ignore) {}
        }
        return candidates[0];
    }

    function expandEnvironmentNode(value, env) {
        return String(value || "").replace(/%([^%]+)%/g, function (all, name) {
            return env[name] === undefined ? all : env[name];
        }).replace(/^~(?=[\\/])/, env.USERPROFILE || env.HOME || "~");
    }

    function newestChatFileNode(fs, path, dir, pattern) {
        var re = new RegExp(pattern);
        var names, matches, i, full, stat;
        try { names = fs.readdirSync(dir); } catch (e) { return null; }
        matches = [];
        for (i = 0; i < names.length; i++) {
            if (!re.test(names[i])) continue;
            full = path.join(dir, names[i]);
            try {
                stat = fs.statSync(full);
                if (stat.isFile()) matches.push({ path: full, name: names[i], mtime: stat.mtimeMs || stat.mtime.getTime() });
            } catch (ignore) {}
        }
        matches.sort(function (a, b) {
            if (a.name < b.name) return 1;
            if (a.name > b.name) return -1;
            return b.mtime - a.mtime;
        });
        return matches.length ? matches[0].path : null;
    }

    function createNodeLogReader(fs, path, state, onChat) {
        var dir = resolveLogsDirectoryNode(fs, path, require("os"), state.config);
        var currentPath = null, fd = null, position = 0, pending = Buffer.alloc(0);
        var firstOpen = newestChatFileNode(fs, path, dir, state.config.log_file_pattern) !== null;
        var regex = makeChatRegex(state.config);

        function switchFile(nextPath) {
            var stat;
            if (!nextPath || nextPath === currentPath) return;
            if (fd !== null) {
                try { fs.closeSync(fd); } catch (ignore) {}
                fd = null;
            }
            try {
                fd = fs.openSync(nextPath, "r");
                stat = fs.fstatSync(fd);
                position = firstOpen ? stat.size : 0;
                firstOpen = false;
                currentPath = nextPath;
                pending = Buffer.alloc(0);
                status(state, "Watching chat log: " + currentPath);
            } catch (e) {
                fd = null;
                currentPath = null;
                errorLine("[log] Cannot open " + nextPath + ": " + e.message);
            }
        }

        function poll() {
            var latest = newestChatFileNode(fs, path, dir, state.config.log_file_pattern);
            var stat, available, count, buffer, combined, start, end, lineBuffer, line, parsed;
            if (!latest) {
                if (currentPath) status(state, "Waiting for a TruckersMP chat log in " + dir);
                return;
            }
            switchFile(latest);
            if (fd === null) return;
            try {
                stat = fs.fstatSync(fd);
                if (stat.size < position) {
                    position = 0;
                    pending = Buffer.alloc(0);
                    status(state, "Chat log was truncated; reading from the beginning.");
                }
                available = stat.size - position;
                while (available > 0) {
                    count = Math.min(available, 65536);
                    buffer = Buffer.allocUnsafe(count);
                    count = fs.readSync(fd, buffer, 0, count, position);
                    if (!count) break;
                    position += count;
                    available -= count;
                    combined = pending.length ? Buffer.concat([pending, buffer.slice(0, count)]) : buffer.slice(0, count);
                    start = 0;
                    for (end = 0; end < combined.length; end++) {
                        if (combined[end] !== 10) continue;
                        lineBuffer = combined.slice(start, end);
                        start = end + 1;
                        if (lineBuffer.length && lineBuffer[lineBuffer.length - 1] === 13) {
                            lineBuffer = lineBuffer.slice(0, lineBuffer.length - 1);
                        }
                        if (lineBuffer.length > 256 * 1024) continue;
                        line = lineBuffer.toString("utf8").replace(/^\uFEFF/, "");
                        parsed = parseChatLine(line, regex, state.config.max_message_chars);
                        if (parsed) onChat(parsed);
                    }
                    pending = combined.slice(start);
                    if (pending.length > 256 * 1024) pending = Buffer.alloc(0);
                }
            } catch (e) {
                errorLine("[log] Read error: " + e.message);
                if (fd !== null) {
                    try { fs.closeSync(fd); } catch (ignore) {}
                    fd = null;
                }
                currentPath = null;
            }
        }

        return {
            directory: dir,
            poll: poll,
            close: function () {
                if (fd !== null) {
                    try { fs.closeSync(fd); } catch (ignore) {}
                    fd = null;
                }
            }
        };
    }

    function createHttpsProxyAgent(http, https, tls, proxyText) {
        var url = require("url");
        var proxy = url.parse(proxyText);
        if (proxy.protocol !== "http:" || !proxy.hostname) {
            throw new Error("api_proxy_url must be an http:// proxy, for example http://127.0.0.1:10809");
        }
        var proxyHeaders = {};
        if (proxy.auth) {
            proxyHeaders["Proxy-Authorization"] =
                "Basic " + Buffer.from(decodeURIComponent(proxy.auth), "utf8").toString("base64");
        }
        var agent = new https.Agent({ keepAlive: false });
        agent.createConnection = function (options, callback) {
            var connectRequest, completed = false;
            function finish(err, socket) {
                if (completed) return;
                completed = true;
                callback(err, socket);
            }
            connectRequest = http.request({
                hostname: proxy.hostname,
                port: proxy.port || 8080,
                method: "CONNECT",
                path: options.hostname + ":" + (options.port || 443),
                headers: proxyHeaders
            });
            connectRequest.on("connect", function (res, socket, head) {
                var secureSocket;
                if (res.statusCode !== 200) {
                    socket.destroy();
                    finish(new Error("HTTPS proxy CONNECT returned HTTP " + res.statusCode));
                    return;
                }
                if (head && head.length) socket.unshift(head);
                secureSocket = tls.connect({
                    socket: socket,
                    servername: options.servername || options.hostname,
                    rejectUnauthorized: true
                });
                secureSocket.once("secureConnect", function () { finish(null, secureSocket); });
                secureSocket.once("error", function (e) { finish(e); });
            });
            connectRequest.on("error", function (e) { finish(e); });
            connectRequest.end();
            return undefined;
        };
        return agent;
    }

    function httpPostNode(c, body, callback) {
        var http = require("http");
        var https = require("https");
        var tls = require("tls");
        var url = require("url");
        var endpoint, parsed, transport, headers, request, responseBody = "", completed = false;
        var proxyText = c.api_proxy_url || process.env.HTTPS_PROXY || process.env.https_proxy || "";
        var proxy = null, requestOptions, agent = null;
        function finish(err, data) {
            if (completed) return;
            completed = true;
            callback(err, data);
        }
        try {
            endpoint = apiEndpoint(c.api_base_url);
            parsed = url.parse(endpoint);
            if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
                throw new Error("api_base_url must use http:// or https://");
            }
            transport = parsed.protocol === "https:" ? https : http;
            headers = {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Content-Length": Buffer.byteLength(body, "utf8")
            };
            if (c.api_key) headers.Authorization = "Bearer " + c.api_key;

            requestOptions = {
                protocol: parsed.protocol,
                hostname: parsed.hostname,
                port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
                path: parsed.path || "/",
                method: "POST",
                headers: headers
            };

            if (proxyText) {
                proxy = url.parse(proxyText);
                if (proxy.protocol !== "http:" || !proxy.hostname) {
                    throw new Error("api_proxy_url must be an http:// proxy.");
                }
                if (parsed.protocol === "https:") {
                    agent = createHttpsProxyAgent(http, https, tls, proxyText);
                    requestOptions.agent = agent;
                } else {
                    requestOptions.hostname = proxy.hostname;
                    requestOptions.port = proxy.port || 8080;
                    requestOptions.path = endpoint;
                    headers.Host = parsed.host;
                    if (proxy.auth) {
                        headers["Proxy-Authorization"] =
                            "Basic " + Buffer.from(decodeURIComponent(proxy.auth), "utf8").toString("base64");
                    }
                }
            }

            request = transport.request(requestOptions, function (res) {
                res.setEncoding("utf8");
                res.on("data", function (chunk) {
                    responseBody += chunk;
                    if (responseBody.length > 4 * 1024 * 1024) {
                        request.destroy(new Error("API response exceeded 4 MiB."));
                    }
                });
                res.on("end", function () {
                    var data;
                    try { data = JSON.parse(responseBody); } catch (e) {
                        finish(new Error("Invalid JSON response (HTTP " + res.statusCode + ")."));
                        return;
                    }
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        finish(new Error(data && data.error && data.error.message ?
                            data.error.message : "API returned HTTP " + res.statusCode));
                        return;
                    }
                    finish(null, data);
                });
            });
            request.setTimeout(c.request_timeout_ms, function () {
                request.destroy(new Error("API request timed out."));
            });
            request.on("error", function (e) { finish(e); });
            request.end(body, "utf8");
        } catch (e) {
            finish(e);
        }
    }

    var OVERLAY_HTML = [
        "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>",
        "<meta name='viewport' content='width=device-width,initial-scale=1'>",
        "<title>TruckersMP Chat Translator</title><style>",
        "*{box-sizing:border-box}body{margin:0;background:#11151c;color:#e8edf5;font:14px/1.5 Segoe UI,Arial,sans-serif}",
        "header{position:sticky;top:0;background:#171e29;padding:12px 16px;border-bottom:1px solid #303a49;z-index:2}",
        "header b{font-size:15px}header small{display:block;color:#93a0b2;margin-top:2px}",
        "#feed{padding:10px 12px 30px}.item{margin:0 0 9px;padding:10px 12px;background:#1a222e;border:1px solid #2a3544;border-radius:8px;overflow-wrap:anywhere}",
        ".meta{color:#94a4b8;font-size:12px;margin-bottom:5px}.player{color:#91c7ff;font-weight:600}",
        ".original{color:#e6eaf0;white-space:pre-wrap}.translated{color:#9fe2b1;margin-top:6px;white-space:pre-wrap}",
        ".status{color:#e7c77e;background:#29251b;border-color:#55482c}.empty{color:#91a0b2;text-align:center;padding:36px 12px}",
        "</style></head><body><header><b>TruckersMP Chat Translator</b><small id='state'>Connecting to local translator…</small></header>",
        "<main id='feed'><div class='empty'>Waiting for TruckersMP chat messages…</div></main>",
        "<script>",
        "(function(){var last=0,feed=document.getElementById('feed'),state=document.getElementById('state');",
        "function el(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}",
        "function add(m){var box=el('article','item'+(m.type==='status'?' status':''));",
        "if(m.type==='status'){box.textContent=m.text;}else{",
        "box.appendChild(el('div','meta',(m.channel||'')+' '+(m.time||'')+'  '));",
        "box.lastChild.appendChild(el('span','player',m.player||'Unknown'));",
        "box.lastChild.appendChild(document.createTextNode('  ('+(m.player_id||'?')+')'));",
        "box.appendChild(el('div','original',m.original||''));",
        "box.appendChild(el('div','translated','译文：'+(m.translated||'')));}",
        "if(feed.firstChild&&feed.firstChild.className==='empty')feed.removeChild(feed.firstChild);",
        "feed.insertBefore(box,feed.firstChild);while(feed.children.length>120)feed.removeChild(feed.lastChild);}",
        "function poll(){var x=new XMLHttpRequest();x.open('GET','/api/messages?since='+last,true);x.timeout=5000;",
        "x.onreadystatechange=function(){if(x.readyState!==4)return;if(x.status===200){try{var d=JSON.parse(x.responseText),i;",
        "for(i=0;i<d.messages.length;i++){add(d.messages[i]);if(d.messages[i].id>last)last=d.messages[i].id;}",
        "state.textContent=d.running?'Running · '+d.log_directory:'Stopped';}catch(e){state.textContent='Invalid local response';}}",
        "setTimeout(poll,700);};x.ontimeout=function(){setTimeout(poll,1200);};x.onerror=function(){state.textContent='Local translator disconnected';setTimeout(poll,1500);};x.send(null);}",
        "poll();})();</script></body></html>"
    ].join("");

    function createOverlayNode(http, urlModule, c, state, logDirectory, onReady) {
        if (!c.overlay_enabled) {
            status(state, "Browser overlay is disabled; translated messages will appear in the console.");
            return null;
        }
        var server = http.createServer(function (req, res) {
            var parsed = urlModule.parse(req.url, true);
            res.setHeader("Cache-Control", "no-store");
            if (req.method !== "GET") {
                res.writeHead(405); res.end("Method not allowed"); return;
            }
            if (parsed.pathname === "/" || parsed.pathname === "/index.html") {
                res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
                res.end(OVERLAY_HTML);
                return;
            }
            if (parsed.pathname === "/api/messages") {
                var since = Math.max(0, parseInt(parsed.query.since || "0", 10) || 0);
                var result = [], i;
                for (i = 0; i < state.messages.length; i++) {
                    if (state.messages[i].id > since) result.push(state.messages[i]);
                }
                res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({
                    running: state.active,
                    log_directory: logDirectory,
                    messages: result
                }));
                return;
            }
            if (parsed.pathname === "/health") {
                res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("ok");
                return;
            }
            res.writeHead(404); res.end("Not found");
        });
        server.on("error", function (e) {
            errorLine("[overlay] " + e.message);
            status(state, "Local browser overlay failed to start: " + e.message);
        });
        server.listen(c.overlay_port, c.overlay_host, function () {
            var address = "http://" + c.overlay_host + ":" + c.overlay_port + "/";
            status(state, "Browser translation window: " + address);
            if (onReady) onReady(address);
        });
        return server;
    }

    function openBrowserNode(childProcess, address) {
        var child;
        try {
            if (process.platform === "win32") {
                child = childProcess.spawn(process.env.COMSPEC || "cmd.exe",
                    ["/c", "start", "", address], { detached: true, stdio: "ignore", windowsHide: true });
            } else if (process.platform === "darwin") {
                child = childProcess.spawn("open", [address], { detached: true, stdio: "ignore" });
            } else {
                child = childProcess.spawn("xdg-open", [address], { detached: true, stdio: "ignore" });
            }
            if (child && child.unref) child.unref();
        } catch (e) {
            errorLine("[overlay] Browser launch failed: " + e.message);
        }
    }

    function startNode() {
        var fs = require("fs");
        var path = require("path");
        var osModule = require("os");
        var http = require("http");
        var url = require("url");
        var childProcess = require("child_process");
        var configPath = path.join(__dirname, "config.ini");
        var rawConfig, config, state, reader, overlayServer = null, cleanupTimer = null, stopped = false;

        try {
            rawConfig = fs.readFileSync(configPath, "utf8");
        } catch (e) {
            errorLine("Cannot read config.ini beside main.js: " + e.message);
            return;
        }
        config = normalizeConfig(mergeConfig(parseIni(rawConfig)));
        if (!config.api_key) {
            errorLine("Set api_key in config.ini before translating. The program will still start.");
        }
        state = createState(config);
        reader = createNodeLogReader(fs, path, state, function (item) { enqueueChat(state, item); });

        writeLine("TruckersMP Chat Translator — single-file mode");
        writeLine("Runtime: Node.js " + process.versions.node);
        writeLine("Logs: " + reader.directory);
        writeLine("API: " + config.api_base_url + " (model: " + config.model + ")");
        status(state, "Translator started. Waiting for new chat messages.");

        overlayServer = createOverlayNode(http, url, config, state, reader.directory, function (address) {
            if (config.overlay_open_browser) openBrowserNode(childProcess, address);
        });

        function poll() {
            if (stopped) return;
            try { reader.poll(); } catch (e) { errorLine("[log] " + e.message); }
            setTimeout(poll, config.poll_interval_ms);
        }
        poll();

        cleanupTimer = setInterval(function () { cleanupMemory(state); }, config.cache_cleanup_interval_seconds * 1000);

        function stop() {
            if (stopped) return;
            stopped = true;
            state.active = false;
            if (cleanupTimer) clearInterval(cleanupTimer);
            reader.close();
            if (overlayServer) overlayServer.close();
            writeLine("Stopped. Translation cache and message state were memory-only.");
        }
        process.on("SIGINT", function () { stop(); process.exit(0); });
        process.on("SIGTERM", function () { stop(); process.exit(0); });
    }

    /* QuickJS mode: console-only fallback. The stock QuickJS engine does not
       define HTTP, a desktop window, or Node's fs/https modules. This adapter
       uses quickjs-libc std/os plus Windows PowerShell for HTTPS. */
    function qjsBase64Utf16LE(text) {
        var bytes = [], i, code, out = "", alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for (i = 0; i < text.length; i++) {
            code = text.charCodeAt(i);
            bytes.push(code & 255, (code >> 8) & 255);
        }
        for (i = 0; i < bytes.length; i += 3) {
            var a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0;
            var d = i + 2 < bytes.length ? bytes[i + 2] : 0;
            out += alphabet.charAt(a >> 2);
            out += alphabet.charAt(((a & 3) << 4) | (b >> 4));
            out += i + 1 < bytes.length ? alphabet.charAt(((b & 15) << 2) | (d >> 6)) : "=";
            out += i + 2 < bytes.length ? alphabet.charAt(d & 63) : "=";
        }
        return out;
    }

    function qjsBase64Utf8(text) {
        var encoded = unescape(encodeURIComponent(text));
        var out = "", alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", i;
        for (i = 0; i < encoded.length; i += 3) {
            var a = encoded.charCodeAt(i);
            var b = i + 1 < encoded.length ? encoded.charCodeAt(i + 1) : 0;
            var d = i + 2 < encoded.length ? encoded.charCodeAt(i + 2) : 0;
            out += alphabet.charAt(a >> 2);
            out += alphabet.charAt(((a & 3) << 4) | (b >> 4));
            out += i + 1 < encoded.length ? alphabet.charAt(((b & 15) << 2) | (d >> 6)) : "=";
            out += i + 2 < encoded.length ? alphabet.charAt(d & 63) : "=";
        }
        return out;
    }

    function qjsPowerShellQuoteBase64(text) {
        return "[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
            qjsBase64Utf8(text) + "'))";
    }

    function qjsBase64DecodeUtf8(input) {
        var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        var bytes = [], buffer = 0, bits = 0, i, ch, value, escaped = "";
        input = String(input || "").replace(/\\s+/g, "");
        if (!input || input.length % 4 !== 0 ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(input) ||
            /=/.test(input.substring(0, input.length - 2))) {
            throw new Error("HTTPS response contains malformed Base64 data.");
        }
        for (i = 0; i < input.length; i++) {
            ch = input.charAt(i);
            if (ch === "=") break;
            value = alphabet.indexOf(ch);
            if (value < 0) throw new Error("HTTPS response contains malformed Base64 data.");
            buffer = (buffer << 6) | value;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                bytes.push((buffer >> bits) & 255);
            }
        }
        for (i = 0; i < bytes.length; i++) {
            escaped += "%" + (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
        }
        try {
            return decodeURIComponent(escaped);
        } catch (e) {
            throw new Error("HTTPS response is not valid UTF-8: " + e.message);
        }
    }

    function httpPostQuickJS(c, body) {
        var endpoint = apiEndpoint(c.api_base_url);
        var ps, encoded, command, pipe, output, jsonText, response, result;
        if (typeof QJS_STD.popen !== "function") {
            throw new Error("This QuickJS build does not expose QJS_STD.popen; HTTPS adapter unavailable.");
        }

        /*
         * Keep the HTTP response as raw bytes all the way back to QuickJS.
         * Do not decode/re-encode JSON in PowerShell: that creates an extra
         * Windows PowerShell 5.1 charset-conversion point. The pipe carries
         * Base64 ASCII only; QuickJS performs the sole UTF-8 decode.
         */
        ps = "$ErrorActionPreference='Stop';" +
            "$u=" + qjsPowerShellQuoteBase64(endpoint) + ";" +
            "$b=" + qjsPowerShellQuoteBase64(body) + ";" +
            "$k=" + qjsPowerShellQuoteBase64(c.api_key) + ";" +
            "$p=" + qjsPowerShellQuoteBase64(c.api_proxy_url || "") + ";" +
            "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12;" +
            "$req=[Net.HttpWebRequest]::Create($u);" +
            "$req.Method='POST';" +
            "$req.ContentType='application/json; charset=utf-8';" +
            "$req.Accept='application/json';" +
            "$req.Timeout=" + c.request_timeout_ms + ";" +
            "$req.ReadWriteTimeout=" + c.request_timeout_ms + ";" +
            "if($k){$req.Headers.Add('Authorization','Bearer '+$k)};" +
            "if($p){$req.Proxy=New-Object Net.WebProxy -ArgumentList $p};" +
            "$outBytes=[Text.Encoding]::UTF8.GetBytes($b);" +
            "$req.ContentLength=$outBytes.Length;" +
            "$requestStream=$req.GetRequestStream();" +
            "$requestStream.Write($outBytes,0,$outBytes.Length);" +
            "$requestStream.Close();" +
            "$resp=$null;" +
            "try{$resp=$req.GetResponse()}catch [Net.WebException]{if($_.Exception.Response){$resp=$_.Exception.Response}else{throw}};" +
            "$responseStream=$resp.GetResponseStream();" +
            "$memoryStream=New-Object IO.MemoryStream;" +
            "$responseStream.CopyTo($memoryStream);" +
            "$responseBytes=$memoryStream.ToArray();" +
            "[Console]::Write('__QJS_HTTP_RESPONSE_BEGIN__');" +
            "[Console]::Write([Convert]::ToBase64String($responseBytes));" +
            "[Console]::Write('__QJS_HTTP_RESPONSE_END__');" +
            "$responseStream.Close();$memoryStream.Close();$resp.Close();";
        encoded = qjsBase64Utf16LE(ps);
        command = "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand " + encoded;
        pipe = QJS_STD.popen(command, "r");
        if (!pipe) throw new Error("Could not start PowerShell HTTPS adapter.");
        try {
            output = pipe.readAsString(6 * 1024 * 1024);
        } finally {
            pipe.close();
        }
        if (!output) throw new Error("PowerShell HTTPS request failed or returned no data. Check API URL, key, proxy and TLS connectivity.");

        /*
         * PowerShell may write host diagnostics or native-command noise to
         * stdout on some Windows configurations. Extract only the explicitly
         * framed Base64 payload instead of treating the entire pipe as Base64.
         */
        var beginMarker = "__QJS_HTTP_RESPONSE_BEGIN__";
        var endMarker = "__QJS_HTTP_RESPONSE_END__";
        var beginAt = output.indexOf(beginMarker);
        var endAt = beginAt < 0 ? -1 : output.indexOf(endMarker, beginAt + beginMarker.length);
        if (beginAt < 0 || endAt < 0) {
            throw new Error("HTTPS adapter did not return a complete response frame. Output: " +
                String(output).replace(/[\\r\\n\\t]+/g, " ").substring(0, 240));
        }
        encoded = trim(output.substring(beginAt + beginMarker.length, endAt));
        if (!encoded) throw new Error("HTTPS response body was empty.");
        jsonText = qjsBase64DecodeUtf8(encoded);
        try { response = JSON.parse(jsonText); } catch (e) {
            throw new Error("Could not parse UTF-8 HTTPS response: " + jsonText.substring(0, 300));
        }
        result = extractTranslation(response);
        return result;
    }

    function getQjsEnvironment(name) {
        try { return QJS_STD.getenv(name) || ""; } catch (ignore) { return ""; }
    }

    function joinQjsPath(a, b) {
        return String(a).replace(/[\\\/]+$/, "") + "\\" + String(b).replace(/^[\\\/]+/, "");
    }

    function qjsListDirectory(dir) {
        var result;
        try { result = QJS_OS.readdir(dir); } catch (e) { return null; }
        if (result && Object.prototype.toString.call(result) === "[object Array]" &&
            result.length >= 2 && typeof result[1] === "number") {
            return result[1] === 0 ? result[0] : null;
        }
        return result;
    }

    function qjsFindLogsDirectory(c) {
        var home = getQjsEnvironment("USERPROFILE");
        var docs;
        if (c.logs_dir) return c.logs_dir;
        if (!home) home = getQjsEnvironment("HOMEDRIVE") + getQjsEnvironment("HOMEPATH");
        docs = joinQjsPath(home, "Documents");
        var ets = joinQjsPath(joinQjsPath(docs, "ETS2MP"), "logs");
        var ats = joinQjsPath(joinQjsPath(docs, "ATSMP"), "logs");
        if (qjsListDirectory(ets) !== null) return ets;
        return ats;
    }

    function qjsNewestFile(dir, pattern) {
        var names = qjsListDirectory(dir), re = new RegExp(pattern), matches = [], i;
        if (!names) return null;
        for (i = 0; i < names.length; i++) {
            if (re.test(names[i])) matches.push(String(names[i]));
        }
        matches.sort();
        return matches.length ? joinQjsPath(dir, matches[matches.length - 1]) : null;
    }

    function qjsReadFromFile(fileName, offset, maxBytes) {
        var file = QJS_STD.open(fileName, "rb"), size, data;
        if (!file) return null;
        try {
            file.seek(0, 2);
            size = file.tell();
            if (size < offset) offset = 0;
            file.seek(offset, 0);
            data = file.readAsString(Math.min(maxBytes, Math.max(0, size - offset)));
            /*
             * file offsets and read lengths are byte-based, while String.length
             * counts UTF-16 code units. Use the file's actual post-read cursor
             * so UTF-8 text (including CJK characters and surrogate pairs)
             * cannot desynchronize the next read position.
             */
            return { data: data || "", position: file.tell(), size: size };
        } finally {
            file.close();
        }
    }

    function startQuickJS() {
        var configText, config, state, logsDir, regex, current = null, position = 0;
        var pendingText = "", firstFile = true, lastCleanup = Date.now();
        var stopRequested = false, signalInstalled = false;
        if (typeof QJS_STD.open !== "function" || typeof QJS_OS.readdir !== "function" ||
            typeof QJS_OS.sleep !== "function") {
            errorLine("QuickJS requires quickjs-libc QJS_STD.open, QJS_OS.readdir and QJS_OS.sleep.");
            errorLine("For the full browser translation window, run this same main.js with Node.js 12+.");
            return;
        }
        try {
            configText = QJS_STD.loadFile("config.ini");
            if (configText === null) throw new Error("config.ini was not found in the current directory.");
            config = normalizeConfig(mergeConfig(parseIni(configText)));
            state = createState(config);
            logsDir = qjsFindLogsDirectory(config);
            firstFile = !!qjsNewestFile(logsDir, config.log_file_pattern);
            regex = makeChatRegex(config);
        } catch (e) {
            errorLine("[QuickJS] " + e.message);
            return;
        }
        writeLine("TruckersMP Chat Translator — QuickJS console mode");
        writeLine("Logs: " + logsDir);
        status(state, "QuickJS mode started. No browser overlay is available in stock QuickJS.");
        if (typeof QJS_OS.signal === "function") {
            try {
                QJS_OS.signal(2, function () { stopRequested = true; });
                signalInstalled = true;
                status(state, "Press Ctrl+C to stop safely.");
            } catch (signalError) {
                errorLine("[QuickJS] Could not install Ctrl+C handler: " + signalError.message);
            }
        }
        if (!signalInstalled) {
            status(state, "Ctrl+C uses the default console interrupt because signal handling is unavailable.");
        }

        while (!stopRequested) {
            try {
                var latest = qjsNewestFile(logsDir, config.log_file_pattern);
                if (latest && latest !== current) {
                    current = latest;
                    pendingText = "";
                    var initial = qjsReadFromFile(current, 0, 1024 * 1024);
                    if (initial) {
                        position = firstFile ? initial.size : 0;
                        firstFile = false;
                        status(state, "Watching chat log: " + current);
                    }
                } else if (current) {
                    var chunk = qjsReadFromFile(current, position, 65536);
                    if (chunk) {
                        if (chunk.size < position) {
                            position = 0;
                            pendingText = "";
                            chunk = qjsReadFromFile(current, position, 65536);
                        }
                        if (chunk) {
                            position = chunk.position;
                            pendingText += chunk.data;
                            var newline;
                            while ((newline = pendingText.indexOf("\n")) >= 0) {
                                var line = pendingText.substring(0, newline).replace(/\r$/, "");
                                pendingText = pendingText.substring(newline + 1);
                                var parsed = parseChatLine(line, regex, config.max_message_chars);
                                if (parsed) {
                                    try {
                                        var key = cacheKey(parsed, config.target_language);
                                        var cached = cacheGet(state, key);
                                        if (cached !== null) {
                                            writeLine("[" + parsed.channel + "] " + parsed.player + ": " + cached);
                                        } else {
                                            var translated = httpPostQuickJS(config, buildRequestBody(config, parsed));
                                            cachePut(state, key, translated);
                                            writeLine("[" + parsed.channel + "] " + parsed.player + ": " + parsed.text);
                                            writeLine("  => " + translated);
                                        }
                                    } catch (translateError) {
                                        errorLine("[translation] " + translateError.message);
                                    }
                                }
                            }
                            if (pendingText.length > 256 * 1024) pendingText = "";
                        }
                    }
                }
                if (Date.now() - lastCleanup >= config.cache_cleanup_interval_seconds * 1000) {
                    cleanupMemory(state);
                    lastCleanup = Date.now();
                }
            } catch (e) {
                errorLine("[QuickJS] " + e.message);
            }
            if (!stopRequested) QJS_OS.sleep(config.poll_interval_ms);
        }
        state.active = false;
        state.queue.length = 0;
        state.pending = Object.create(null);
        writeLine("");
        writeLine("Shutdown requested. QuickJS translator stopped safely.");
        writeLine("Translation cache and runtime state were memory-only and have been released.");
    }

    if (IS_NODE) {
        var major = parseInt(process.versions.node.split(".")[0], 10);
        if (major < 12) {
            errorLine("Node.js 12 or newer is required. Current version: " + process.versions.node);
            return;
        }
        startNode();
    } else if (IS_QJS) {
        startQuickJS();
    } else {
        import("std").then(function (stdModule) {
            import("os").then(function (osModule) {
                QJS_STD = stdModule;
                QJS_OS = osModule;
                IS_QJS = true;
                startQuickJS();
            }, function (e) {
                errorLine("QuickJS os module could not be loaded: " + e.message);
            });
        }, function (e) {
            errorLine("This host is not Node.js and does not provide the QuickJS std/os modules: " + e.message);
        });
    }
}());
