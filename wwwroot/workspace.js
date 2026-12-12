// Workspace: tab switching, split-pane resizing, fullscreen, keyboard
// shortcuts, touch swipe and persisted layout. Talks to TerminalWorkspace
// through a DotNetObjectReference set via window.workspace.init.
(function () {
    "use strict";

    var LAYOUT_KEY = "blazorterm-workspace-layout";
    var dotNet = null;

    function workspaceRoot() {
        return document.querySelector(".terminal-workspace");
    }

    function activePane() {
        return document.querySelector(".workspace-pane.is-active");
    }

    window.workspace = {
        init: function (ref) {
            dotNet = ref;
        },

        loadLayout: function () {
            try {
                if (new URLSearchParams(location.search).has("cmd")) return null;
                const saved = localStorage.getItem(LAYOUT_KEY);
                return saved && saved.length < 8192 ? saved : null;
            } catch (e) {
                return null;
            }
        },

        saveLayout: function (json) {
            try {
                localStorage.setItem(LAYOUT_KEY, json);
            } catch (e) { }
        },

        clearLayout: function () {
            try {
                localStorage.removeItem(LAYOUT_KEY);
            } catch (e) { }
        },

        focusActive: function () {
            var pane = activePane();
            const input = pane?.querySelector("input.command-input");
            const output = pane?.querySelector(".terminal");
            if (input && output) window.terminalUi.focusAndScroll(input.id, output.id);
        },

        toggleFullscreen: async function () {
            if (document.fullscreenElement) {
                await document.exitFullscreen();
                return false;
            }
            var host = document.querySelector(".terminal-window") || document.documentElement;
            try {
                await host.requestFullscreen({ navigationUI: "hide" });
                return true;
            } catch (e) {
                return false;
            }
        }
    };

    // Keyboard shortcuts (capture phase so they win over the terminal input).
    document.addEventListener("keydown", function (event) {
        if (!dotNet || !workspaceRoot()) return;

        var shortcut = null;
        if (event.ctrlKey || event.metaKey) {
            var key = event.key.toLowerCase();
            if (event.altKey && key === "t") shortcut = "newTab";
            else if (event.altKey && key === "w") shortcut = "closeTab";
            else if (event.altKey && key === "arrowleft") shortcut = "prevTab";
            else if (event.altKey && key === "arrowright") shortcut = "nextTab";
            else if (key === "\\") shortcut = "split";
            else if (event.altKey && key === "p") shortcut = "togglePreview";
        } else if (event.key === "F11") {
            shortcut = "toggleFullscreen";
        }

        if (shortcut) {
            event.preventDefault();
            event.stopPropagation();
            dotNet.invokeMethodAsync("OnShortcut", shortcut);
        }
    }, true);

    // Splitter drag resizing.
    var drag = null;

    function clampGrow(value) {
        return Math.max(0.3, value);
    }

    document.addEventListener("pointerdown", function (event) {
        var splitter = event.target && event.target.closest ? event.target.closest(".workspace-splitter") : null;
        if (!splitter) return;
        var panes = splitter.closest(".workspace-panes");
        var before = splitter.previousElementSibling;
        var after = splitter.nextElementSibling;
        if (!panes || !before || !after) return;

        drag = {
            before: before,
            after: after,
            startX: event.clientX,
            beforeGrow: parseFloat(before.style.flexGrow) || parseFloat(getComputedStyle(before).flexGrow) || 1,
            afterGrow: parseFloat(after.style.flexGrow) || parseFloat(getComputedStyle(after).flexGrow) || 1,
            totalWidth: panes.clientWidth
        };
        splitter.classList.add("dragging");
        document.body.classList.add("workspace-resizing");
        event.preventDefault();
    }, true);

    document.addEventListener("pointermove", function (event) {
        if (!drag) return;
        var delta = event.clientX - drag.startX;
        var growPerPixel = (drag.beforeGrow + drag.afterGrow) / Math.max(1, drag.totalWidth);
        var beforeGrow = clampGrow(drag.beforeGrow + delta * growPerPixel);
        var afterGrow = clampGrow(drag.afterGrow - delta * growPerPixel);
        drag.before.style.flexGrow = String(beforeGrow);
        drag.after.style.flexGrow = String(afterGrow);
    }, true);

    function finishDrag() {
        if (!drag) return;
        var before = drag.before;
        var after = drag.after;
        var beforeGrow = parseFloat(before.style.flexGrow);
        var afterGrow = parseFloat(after.style.flexGrow);
        drag = null;
        document.body.classList.remove("workspace-resizing");
        document.querySelectorAll(".workspace-splitter.dragging").forEach(function (s) {
            s.classList.remove("dragging");
        });
        if (dotNet && before && after) {
            dotNet.invokeMethodAsync("OnResize",
                parseInt(before.dataset.paneId, 10),
                parseInt(after.dataset.paneId, 10),
                beforeGrow,
                afterGrow);
        }
    }

    document.addEventListener("pointerup", finishDrag, true);
    document.addEventListener("pointercancel", finishDrag, true);

    // Touch swipe to switch tabs.
    var swipe = null;

    document.addEventListener("pointerdown", function (event) {
        if (event.pointerType !== "touch") return;
        if (!workspaceRoot()) return;
        if (!event.target.closest(".terminal-workspace")) return;
        if (event.target.closest("button, a, input, .workspace-splitter, .workspace-tabs")) return;
        swipe = { x: event.clientX, y: event.clientY, id: event.pointerId, horizontal: false };
    }, true);

    document.addEventListener("pointermove", function (event) {
        if (!swipe || event.pointerId !== swipe.id) return;
        var dx = event.clientX - swipe.x;
        var dy = event.clientY - swipe.y;
        if (!swipe.horizontal && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) {
            swipe.horizontal = true;
        }
    }, true);

    function finishSwipe(event) {
        if (!swipe || event.pointerId !== swipe.id) return;
        var dx = event.clientX - swipe.x;
        var dy = event.clientY - swipe.y;
        if (swipe.horizontal && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            if (dotNet) dotNet.invokeMethodAsync("OnSwipe", dx < 0 ? "next" : "prev");
        }
        swipe = null;
    }

    document.addEventListener("pointerup", finishSwipe, true);
    document.addEventListener("pointercancel", finishSwipe, true);

    // Keep .NET fullscreen state in sync with the browser.
    document.addEventListener("fullscreenchange", function () {
        if (dotNet) dotNet.invokeMethodAsync("OnFullscreenChanged", !!document.fullscreenElement);
    });
})();
