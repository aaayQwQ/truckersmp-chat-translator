/*
 * TMP Chat Translator - portable policy module
 *
 * Syntax target: ECMAScript 5.1. No fetch, Promise, async/await, Map, Set,
 * Node.js modules, DOM, or QuickJS-specific APIs are used here.
 *
 * This file is intentionally host-neutral. A host may load it in QuickJS,
 * Node.js, Deno, Bun, SpiderMonkey, or another ES5-compatible engine and
 * provide its own I/O adapters. The native v0.1 executable currently uses
 * the equivalent C++ path and does not embed a JavaScript runtime yet.
 */
(function (root, factory) {
    "use strict";
    var api = factory();
    if (typeof module === "object" && module && module.exports) {
        module.exports = api;
    } else {
        root.TMPTranslatorRules = api;
    }
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
    "use strict";

    function trim(value) {
        return String(value == null ? "" : value).replace(/^\s+|\s+$/g, "");
    }

    function normalizeMessage(message, maxLength) {
        message = message || {};
        var player = trim(message.player);
        var text = trim(message.text);
        var limit = Number(maxLength || 700);
        if (!isFinite(limit) || limit < 1) limit = 700;
        if (text.length > limit) text = text.substring(0, limit);
        return {
            player: player,
            text: text
        };
    }

    function fingerprint(message) {
        var m = normalizeMessage(message, 10000);
        return (m.player + "\u001f" + m.text).toLowerCase();
    }

    function buildChatCompletionRequest(options, message) {
        options = options || {};
        var m = normalizeMessage(message, options.maxMessageChars || 700);
        var systemPrompt = trim(options.systemPrompt) ||
            "Translate the game chat message into Simplified Chinese. Return only the translation.";
        var targetLanguage = trim(options.targetLanguage) || "Simplified Chinese";
        var model = trim(options.model);
        if (!model) throw new Error("Missing model");
        if (!m.text) throw new Error("Empty message");
        return {
            model: model,
            messages: [
                { role: "system", content: systemPrompt + " Target language: " + targetLanguage + "." },
                { role: "user", content: "Player: " + m.player + "\nMessage: " + m.text }
            ]
        };
    }

    function extractChatCompletion(response) {
        if (!response || !response.choices || !response.choices.length) {
            throw new Error("Missing choices in Chat Completions response");
        }
        var choice = response.choices[0] || {};
        var message = choice.message || {};
        var content = trim(message.content);
        if (!content) throw new Error("Empty translation content");
        return content;
    }

    return {
        normalizeMessage: normalizeMessage,
        fingerprint: fingerprint,
        buildChatCompletionRequest: buildChatCompletionRequest,
        extractChatCompletion: extractChatCompletion
    };
}));
