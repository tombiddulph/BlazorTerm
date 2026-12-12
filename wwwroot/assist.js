// BlazorTerm command assistant.
//
// Command palette (Ctrl+K), history search (Ctrl+R), inline ghost suggestions,
// fuzzy completion with docs, and mobile accessory controls.
//
// Everything is scoped to the closest `.terminal-console` so that multiple
// panes and multiple terminals behave independently. The component
// (CommandAssist.razor) serializes the command catalog and command history into
// `data-catalog` / `data-history` attributes and hands this module a
// DotNetObjectReference whose `run` / `setInput` invokables drive the
// `Run` / `SetInput` EventCallbacks.
//
// Conflict handling with terminal.js: terminal.js installs a bubble-phase
// document keydown listener that calls `stopImmediatePropagation()` for
// ordinary keys and would otherwise swallow Ctrl+K/Ctrl+R. This module instead
// listens in the capture phase, which always runs first, and calls
// `stopPropagation()` only for the keys it owns, so terminal.js (and Blazor's
// own delegated handlers) are left untouched for everything else.

(function () {
    "use strict";

    var states = new WeakMap();   // root element -> state
    function activeStates() {
        return Array.from(document.querySelectorAll(".command-assist"), root => states.get(root)).filter(Boolean);
    }
    var globalReady = false;

    // ---- small helpers -----------------------------------------------------

    function parseJson(el, attribute) {
        var raw = el.getAttribute(attribute);
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (e) { return null; }
    }

    function needsWidthFallback() {
        return !(window.CSS && CSS.supports("field-sizing", "content"));
    }

    function syncInputWidth(input) {
        if (needsWidthFallback() && input) {
            input.style.width = Math.max(1, input.value.length) + "ch";
        }
    }

    function findStateFor(event) {
        var target = event.target;
        if (!target || !target.closest) return null;
        var consoleEl = target.closest(".terminal-console");
        if (!consoleEl) return null;
        var root = consoleEl.querySelector(".command-assist");
        return root ? states.get(root) : null;
    }

    // ---- word / completion logic (mirrors terminal.js completeInput) -------

    function findLastPipeline(value) {
        var quote = null, escaped = false, lastPipe = -1;
        for (var i = 0; i < value.length; i++) {
            var c = value[i];
            if (escaped) escaped = false;
            else if (c === "\\") escaped = true;
            else if (quote) { if (c === quote) quote = null; }
            else if (c === "'" || c === '"') quote = c;
            else if (c === "|") lastPipe = i;
        }
        return lastPipe;
    }

    function currentWord(value) {
        var pipeIndex = findLastPipeline(value);
        var segment = value.substring(pipeIndex + 1);
        var trimmed = segment.trimStart();
        var leading = segment.length - trimmed.length;
        var lastSpace = Math.max(trimmed.lastIndexOf(" "), trimmed.lastIndexOf("\t"));
        var prefix = trimmed.substring(lastSpace + 1);
        var command = trimmed.split(/\s+/)[0].toLowerCase();
        return { pipeIndex: pipeIndex, leading: leading, lastSpace: lastSpace, prefix: prefix, command: command };
    }

    function completionsFor(input, word) {
        var projectCommand = word.command === "project" || word.command === "open" || word.command === "demo";
        var pathCommand = word.command === "cat" || word.command === "ls" || word.command === "tree";
        var dataName;
        if (word.lastSpace === -1) {
            dataName = word.pipeIndex === -1 ? "commandCompletions" : "filterCompletions";
        } else if (projectCommand) dataName = "projectCompletions";
        else if (word.command === "cd") dataName = "directoryCompletions";
        else if (pathCommand) dataName = "pathCompletions";
        else if (word.command === "trace") dataName = "commandCompletions";
        else if (word.command === "help") dataName = "helpCompletions";
        else if (word.command === "man") dataName = "manCompletions";
        else if (word.command === "tour") dataName = "tourCompletions";

        var options = (input.dataset[dataName] || "").split(",").filter(Boolean);
        return options;
    }

    function computeCompletion(input) {
        if (!input || !input.value) return null;
        var word = currentWord(input.value);
        if (!word.prefix) return null;
        var options = completionsFor(input, word);
        var lower = word.prefix.toLowerCase();
        var matches = options.filter(function (o) { return o.toLowerCase().startsWith(lower); });
        if (matches.length === 0) return null;
        var suggestion = matches[0];
        if (suggestion.toLowerCase() === lower) return null; // already complete
        var replacementStart = word.pipeIndex + word.leading + word.lastSpace + 2;
        return {
            suggestion: suggestion,
            suffix: suggestion.slice(word.prefix.length),
            replacementStart: replacementStart,
            single: matches.length === 1
        };
    }

    // ---- ghost suggestion --------------------------------------------------

    function hideGhost(state) {
        if (state.ghost) {
            state.ghost.classList.remove("on");
            state.ghost.textContent = "";
        }
    }

    function renderGhost(state) {
        var ghost = state.ghost;
        if (!ghost) return;
        if (state.popoverOpen || !state.input || document.activeElement !== state.input) {
            hideGhost(state);
            return;
        }
        var completion = computeCompletion(state.input);
        if (!completion) {
            hideGhost(state);
            return;
        }
        var inputRect = state.input.getBoundingClientRect();
        var cursor = state.consoleEl.querySelector(".prompt-row.active-prompt .cursor");
        var anchor = cursor ? cursor.getBoundingClientRect() : inputRect;
        ghost.textContent = completion.suffix;
        ghost.style.left = (cursor ? anchor.right : inputRect.left + inputRect.width) + "px";
        ghost.style.top = inputRect.top + "px";
        ghost.classList.add("on");
    }

    function scheduleGhost(state) {
        if (state._ghostTimer) return;
        state._ghostTimer = setTimeout(function () {
            state._ghostTimer = 0;
            renderGhost(state);
        }, 0);
    }

    function acceptGhost(state) {
        var completion = computeCompletion(state.input);
        if (!completion) return;
        var value = state.input.value;
        var suffix = completion.single && !completion.suggestion.endsWith("/") ? " " : "";
        var next = value.substring(0, completion.replacementStart) + completion.suggestion + suffix;
        setInputValue(state, next);
    }

    // ---- popover -----------------------------------------------------------

    function open(state, mode) {
        state.mode = mode;
        state.query = "";
        state.active = 0;
        state.catalog = parseJson(state.root, "data-catalog") || [];
        state.history = parseJson(state.root, "data-history") || [];
        state.search.value = "";
        state.search.placeholder = mode === "history" ? "Search history…" : "Search commands…";
        state.search.setAttribute("aria-label", mode === "history" ? "Search command history" : "Search commands");
        state.popover.classList.add("open");
        state.popover.setAttribute("aria-hidden", "false");
        state.search.setAttribute("aria-expanded", "true");
        state.popoverOpen = true;
        render(state);
        position(state);
        state.search.focus({ preventScroll: true });
    }

    function close(state, refocus) {
        if (!state.popoverOpen) return;
        state.popoverOpen = false;
        state.popover.classList.remove("open");
        state.search.setAttribute("aria-expanded", "false");
        state.search.setAttribute("aria-activedescendant", "");
        if (refocus && state.input) state.input.focus({ preventScroll: false });
        if (document.activeElement === state.search) state.search.blur();
        state.popover.setAttribute("aria-hidden", "true");
        renderGhost(state);
    }

    function position(state) {
        var pop = state.popover;
        var inputRect = state.input.getBoundingClientRect();
        var width = pop.offsetWidth;
        var viewportW = window.innerWidth;
        var left = inputRect.left;
        if (left + width > viewportW - 8) left = Math.max(8, viewportW - width - 8);
        if (left < 8) left = 8;
        var below = window.innerHeight - inputRect.bottom - 16;
        var above = inputRect.top - 16;
        var useAbove = below < 320 && above > below;
        pop.style.maxHeight = Math.min(420, useAbove ? above : below) + "px";
        var top = useAbove ? inputRect.top - 6 - pop.offsetHeight : inputRect.bottom + 6;
        pop.style.left = left + "px";
        pop.style.top = top + "px";
    }

    function move(state, delta) {
        if (state.results.length === 0) return;
        state.active = (state.active + delta % state.results.length + state.results.length) % state.results.length;
        render(state);
    }

    function commit(state, action) {
        var result = state.results[state.active];
        if (!result) { close(state, true); return; }
        if (state.mode === "history") {
            if (action === "run") runCommand(state, result.text);
            else setInputValue(state, result.text);
        } else {
            if (action === "run") runCommand(state, result.entry.name);
            else setInputValue(state, result.entry.name);
        }
        close(state, action === "run");
    }

    function runCommand(state, command) {
        hideGhost(state);
        if (state.dotNet) {
            state.dotNet.invokeMethodAsync("run", command).catch(function () {});
        }
    }

    function setInputValue(state, value) {
        state.input.value = value;
        syncInputWidth(state.input);
        state.input.focus({ preventScroll: false });
        try { state.input.setSelectionRange(value.length, value.length); } catch (e) {}
        hideGhost(state);
        if (state.dotNet) {
            state.dotNet.invokeMethodAsync("setInput", value).catch(function () {});
        }
    }

    // ---- fuzzy matching ----------------------------------------------------

    function fuzzy(query, text) {
        if (!query) return { score: 0, indices: [] };
        var q = query.toLowerCase();
        var t = text.toLowerCase();
        var qi = 0, score = 0, last = -2;
        var indices = [];
        for (var i = 0; i < t.length && qi < q.length; i++) {
            if (t[i] === q[qi]) {
                var boundary = i === 0 || " -/.".indexOf(t[i - 1]) !== -1;
                var consecutive = i === last + 1;
                score += 2 + (consecutive ? 4 : 0) + (boundary ? 3 : 0);
                indices.push(i);
                last = i;
                qi++;
            }
        }
        if (qi < q.length) return null;
        var span = indices[indices.length - 1] - indices[0] + 1;
        score -= Math.max(0, span - q.length);
        return { score: score, indices: indices };
    }

    function paletteResults(state) {
        var query = state.query.trim().toLowerCase();
        var entries = state.catalog || [];
        if (!query) {
            return entries.slice(0, 30).map(function (entry) {
                return { entry: entry, nameIndices: [], sort: 0 };
            });
        }
        var scored = [];
        entries.forEach(function (entry) {
            var name = fuzzy(query, entry.name);
            var synopsis = fuzzy(query, entry.synopsis);
            var description = fuzzy(query, entry.description);
            if (!name && !synopsis && !description) return;
            var score = (name ? 1000 + name.score * 10 : 0)
                      + (synopsis ? synopsis.score : 0)
                      + (description ? description.score : 0);
            scored.push({
                entry: entry,
                nameIndices: name ? name.indices : [],
                sort: score
            });
        });
        scored.sort(function (a, b) { return b.sort - a.sort; });
        return scored.slice(0, 30);
    }

    function historyResults(state) {
        var query = state.query.trim().toLowerCase();
        var history = (state.history || []).slice().reverse(); // most recent first
        var results = [];
        for (var i = 0; i < history.length; i++) {
            var text = history[i];
            if (!query) {
                results.push({ text: text, indices: [], index: i });
                continue;
            }
            var idx = text.toLowerCase().indexOf(query);
            if (idx >= 0) {
                var indices = [];
                for (var j = 0; j < query.length; j++) indices.push(idx + j);
                results.push({ text: text, indices: indices, index: i });
            }
        }
        return results.slice(0, 30);
    }

    // ---- rendering ---------------------------------------------------------

    function appendHighlighted(container, text, indices) {
        if (!indices || indices.length === 0) {
            container.textContent = text;
            return;
        }
        var last = 0;
        indices.forEach(function (i) {
            if (i > last) container.appendChild(document.createTextNode(text.slice(last, i)));
            var mark = document.createElement("mark");
            mark.textContent = text[i];
            container.appendChild(mark);
            last = i + 1;
        });
        if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)));
    }

    function buildCommandLine(result) {
        var wrap = document.createElement("div");

        var title = document.createElement("div");
        title.className = "assist-item-title";
        var name = document.createElement("span");
        name.className = "assist-item-name";
        appendHighlighted(name, result.entry.name, result.nameIndices);
        var category = document.createElement("span");
        category.className = "assist-item-category";
        category.textContent = result.entry.category;
        title.appendChild(name);
        title.appendChild(category);

        var synopsis = document.createElement("span");
        synopsis.className = "assist-item-synopsis";
        synopsis.textContent = result.entry.synopsis;

        var description = document.createElement("span");
        description.className = "assist-item-desc";
        description.textContent = result.entry.description;

        wrap.appendChild(title);
        wrap.appendChild(synopsis);
        wrap.appendChild(description);
        return wrap;
    }

    function buildHistoryLine(result) {
        var wrap = document.createElement("div");
        var label = document.createElement("span");
        label.className = "assist-item-name";
        appendHighlighted(label, result.text, result.indices);
        wrap.appendChild(label);
        return wrap;
    }

    function render(state) {
        var results = state.mode === "history" ? historyResults(state) : paletteResults(state);
        state.results = results;
        var list = state.list;
        list.textContent = "";

        if (results.length === 0) {
            var empty = document.createElement("li");
            empty.className = "assist-empty";
            empty.textContent = state.mode === "history" ? "No matching history" : "No matching commands";
            list.appendChild(empty);
            setCount(state, 0);
            state.search.setAttribute("aria-activedescendant", "");
            return;
        }

        var fragment = document.createDocumentFragment();
        results.forEach(function (result, index) {
            var item = document.createElement("li");
            item.className = "assist-item";
            item.setAttribute("role", "option");
            item.id = list.id + "-opt-" + index;
            item.setAttribute("aria-selected", index === state.active ? "true" : "false");
            if (index === state.active) item.classList.add("active");
            item.addEventListener("pointerdown", function (e) { e.preventDefault(); });
            item.addEventListener("click", function () {
                state.active = index;
                commit(state, "run");
            });
            item.appendChild(state.mode === "history" ? buildHistoryLine(result) : buildCommandLine(result));
            fragment.appendChild(item);
        });
        list.appendChild(fragment);

        state.search.setAttribute("aria-activedescendant", list.id + "-opt-" + state.active);
        setCount(state, results.length);

        var activeEl = list.querySelector(".assist-item.active");
        if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ block: "nearest" });
    }

    function setCount(state, count) {
        if (state.count) state.count.textContent = count + (count === 1 ? " result" : " results");
    }

    // ---- keyboard ----------------------------------------------------------

    function searchKeydown(state, e) {
        switch (e.key) {
            case "ArrowDown": e.preventDefault(); move(state, 1); break;
            case "ArrowUp": e.preventDefault(); move(state, -1); break;
            case "PageDown": e.preventDefault(); move(state, 5); break;
            case "PageUp": e.preventDefault(); move(state, -5); break;
            case "Home": e.preventDefault(); if (state.results.length) { state.active = 0; render(state); } break;
            case "End": e.preventDefault(); if (state.results.length) { state.active = state.results.length - 1; render(state); } break;
            case "Enter": e.preventDefault(); commit(state, e.shiftKey ? "setInput" : "run"); break;
            case "Tab": e.preventDefault(); commit(state, "setInput"); break;
            case "Escape": e.preventDefault(); close(state, true); break;
        }
    }

    function onGlobalKeydown(e) {
        var state = findStateFor(e);
        if (!state) return;
        var key = e.key;
        var lower = key.toLowerCase();
        var ctrl = e.ctrlKey || e.metaKey;

        if (ctrl && lower === "k") {
            e.preventDefault(); e.stopPropagation();
            if (state.popoverOpen && state.mode === "palette") close(state, true);
            else open(state, "palette");
            return;
        }
        if (ctrl && lower === "r") {
            e.preventDefault(); e.stopPropagation();
            if (state.popoverOpen && state.mode === "history") close(state, true);
            else open(state, "history");
            return;
        }

        if (state.popoverOpen && e.target === state.input) {
            if (key === "Escape" || key === "ArrowDown" || key === "ArrowUp" || key === "Tab" ||
                key === "Enter" || key === "PageDown" || key === "PageUp" || key === "Home" || key === "End") {
                e.preventDefault(); e.stopPropagation();
                searchKeydown(state, e);
                return;
            }
        }

        // Ghost accept while the terminal input is focused. Tab is deliberately
        // left to terminal.js (common-prefix completion); the ghost is accepted
        // with the previously-unused ArrowRight / End keys.
        if (!state.popoverOpen && e.target === state.input && state.ghost.classList.contains("on")) {
            if (key === "ArrowRight" || key === "End") {
                e.preventDefault(); e.stopPropagation();
                acceptGhost(state);
                return;
            }
        }

        // Keep the ghost aligned after value changes that fire no input event
        // (Enter clears, ArrowUp/Down recall via a server round trip).
        if (e.target === state.input && ["Tab", "Enter", "ArrowUp", "ArrowDown"].includes(key)) {
            scheduleGhost(state);
            [60, 180, 400].forEach(function (ms) {
                setTimeout(function () { renderGhost(state); }, ms);
            });
        }
    }

    function onGlobalInput(e) {
        if (e.target && e.target.classList && e.target.classList.contains("command-input")) {
            var state = findStateFor(e);
            if (state) scheduleGhost(state);
        }
    }

    function onGlobalFocusIn(e) {
        if (e.target && e.target.classList && e.target.classList.contains("command-input")) {
            var state = findStateFor(e);
            if (state) scheduleGhost(state);
        }
    }

    function onGlobalFocusOut(e) {
        if (e.target && e.target.classList && e.target.classList.contains("command-input")) {
            var state = findStateFor(e);
            if (state) hideGhost(state);
        }
    }

    function onGlobalScroll(e) {
        if (!e.target || !e.target.classList || !e.target.classList.contains("terminal")) return;
        var state = findStateFor(e);
        if (state) scheduleGhost(state);
    }

    function onGlobalPointerDown(e) {
        // Close any open popover when the pointer lands outside of it.
        activeStates().forEach(function (state) {
            if (!state.popoverOpen) return;
            if (e.target.closest && e.target.closest(".assist-popover")) return;
            if (e.target.closest && e.target.closest(".assist-accessory")) return;
            close(state, false);
        });
    }

    function onGlobalResize() {
        activeStates().forEach(function (state) {
            if (state.popoverOpen) close(state, false);
            hideGhost(state);
        });
    }

    function ensureGlobal() {
        if (globalReady) return;
        globalReady = true;
        document.addEventListener("keydown", onGlobalKeydown, true);
        document.addEventListener("input", onGlobalInput, true);
        document.addEventListener("focusin", onGlobalFocusIn, true);
        document.addEventListener("focusout", onGlobalFocusOut, true);
        document.addEventListener("scroll", onGlobalScroll, true);
        document.addEventListener("pointerdown", onGlobalPointerDown, true);
        window.addEventListener("resize", onGlobalResize);
    }

    // ---- public API --------------------------------------------------------

    function init(root, dotNet) {
        var consoleEl = root.closest(".terminal-console");
        if (!consoleEl) return;
        var input = consoleEl.querySelector("input.command-input");
        if (!input) return;

        var state = {
            root: root,
            consoleEl: consoleEl,
            input: input,
            dotNet: dotNet,
            popover: root.querySelector(".assist-popover"),
            search: root.querySelector(".assist-search"),
            list: root.querySelector(".assist-list"),
            count: root.querySelector(".assist-count"),
            ghost: root.querySelector(".assist-ghost"),
            mode: "palette",
            query: "",
            results: [],
            active: 0,
            popoverOpen: false,
            catalog: [],
            history: []
        };

        states.set(root, state);

        state.search.addEventListener("input", function (e) {
            state.query = state.search.value;
            state.active = 0;
            render(state);
        });
        state.search.addEventListener("keydown", function (e) { searchKeydown(state, e); });

        root.querySelectorAll("[data-terminal-key]").forEach(function (button) {
            button.addEventListener("click", function () {
                const key = button.dataset.terminalKey;
                input.focus({ preventScroll: true });
                input.dispatchEvent(new KeyboardEvent("keydown", {
                    key, ctrlKey: key === "l", bubbles: true, cancelable: true
                }));
            });
        });

        root.querySelectorAll("[data-assist-open]").forEach(function (button) {
            button.addEventListener("click", function () {
                var mode = button.getAttribute("data-assist-open") === "history" ? "history" : "palette";
                open(state, mode);
            });
        });

        ensureGlobal();
    }

    function dispose(root) {
        var state = states.get(root);
        if (!state) return;
        allStates.delete(state);
        states.delete(root);
    }

    window.assist = { init: init, dispose: dispose };
})();
