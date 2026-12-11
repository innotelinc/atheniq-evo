/*
 * AthenIQ themes — the switch. Sets data-theme and data-mode on <html>, remembers
 * the choice in this browser, and marks the pressed button.
 *
 *   window.AtheniqTheme.apply("neon-bloom", "dark")
 *   window.AtheniqTheme.cycle()      light -> dark -> system -> light
 *
 * The page sets data-theme="solar" on <html> so a first visit is already themed
 * before this file runs; the head snippet keeps a remembered choice from flashing.
 */
(function (global) {
  "use strict";

  var THEME_KEY = "atheniq.theme";
  var MODE_KEY = "atheniq.mode";
  var THEMES = ["solar", "neon-bloom", "cyan-surge", "lime-circuit", "ink"];
  var DEFAULT_THEME = "solar";

  function read(key) {
    try {
      return global.localStorage.getItem(key) || "";
    } catch (error) {
      return "";
    }
  }

  function write(key, value) {
    try {
      if (value) global.localStorage.setItem(key, value);
      else global.localStorage.removeItem(key);
    } catch (error) {
      /* a blocked origin still renders; it just does not remember */
    }
  }

  function theme(name) {
    return THEMES.indexOf(name) >= 0 ? name : "";
  }

  function mode(name) {
    return name === "light" || name === "dark" ? name : "system";
  }

  function apply(name, picked) {
    var root = global.document.documentElement;
    root.setAttribute("data-theme", theme(name) || DEFAULT_THEME);
    var next = mode(picked);
    if (next === "system") root.removeAttribute("data-mode");
    else root.setAttribute("data-mode", next);
    paint();
  }

  /** Mark the pressed theme and the current mode on the buttons in the page. */
  function paint() {
    var current = theme(read(THEME_KEY)) || DEFAULT_THEME;
    var picked = mode(read(MODE_KEY));
    var buttons = global.document.querySelectorAll("[data-theme-choice]");
    for (var i = 0; i < buttons.length; i++) {
      var on = buttons[i].getAttribute("data-theme-choice") === current;
      buttons[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
    var toggles = global.document.querySelectorAll("[data-mode-cycle]");
    for (var j = 0; j < toggles.length; j++) {
      toggles[j].setAttribute("data-mode", picked);
      toggles[j].setAttribute("title", "Color mode: " + picked);
      toggles[j].setAttribute("aria-label", "Color mode: " + picked + ". Activate to change.");
    }
  }

  function start() {
    apply(read(THEME_KEY), read(MODE_KEY));
    global.document.addEventListener("click", function (event) {
      var target = event.target.closest ? event.target.closest("[data-theme-choice],[data-mode-cycle]") : null;
      if (!target) return;
      var choice = target.getAttribute("data-theme-choice");
      if (choice) {
        var picked = theme(choice) || DEFAULT_THEME;
        write(THEME_KEY, picked);
        apply(picked, read(MODE_KEY));
        return;
      }
      api.cycle();
    });
  }

  var api = {
    apply: apply,
    setTheme: function (name) {
      var picked = theme(name) || DEFAULT_THEME;
      write(THEME_KEY, picked);
      apply(picked, read(MODE_KEY));
      return picked;
    },
    setMode: function (name) {
      var picked = mode(name);
      write(MODE_KEY, picked === "system" ? "" : picked);
      apply(read(THEME_KEY), picked);
      return picked;
    },
    cycle: function () {
      var order = { system: "light", light: "dark", dark: "system" };
      return api.setMode(order[mode(read(MODE_KEY))] || "light");
    },
    themes: THEMES.slice(),
    start: start,
  };

  global.AtheniqTheme = api;
  if (global.document) {
    if (global.document.readyState === "loading") {
      global.document.addEventListener("DOMContentLoaded", start);
    } else {
      start();
    }
  }
})(typeof window !== "undefined" ? window : this);
