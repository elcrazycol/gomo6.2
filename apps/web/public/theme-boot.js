// Pre-boot theme: resolve and paint the saved theme before any stylesheet
      // or bundle loads, so there is no flash of the default theme (FOUC).
      // Keep the id list in sync with src/theme/registry.ts (guarded by a test).
      (function () {
        try {
          var THEMES = ["ayu", "catppuccin", "contrast", "dracula", "everforest", "flexoki", "g6", "github", "gruvbox", "kanagawa", "modusVivendi", "monokaiPro", "noctis", "nord", "oneDark", "oneLight", "solarized", "tokyoNight"];
          var store = window.localStorage;
          var theme = store.getItem("color-theme");
          if (THEMES.indexOf(theme) === -1) theme = "nord";
          var pref = store.getItem("theme-mode");
          if (pref !== "light" && pref !== "dark" && pref !== "system") {
            var legacy = store.getItem("dark-mode");
            pref = legacy === null ? "system" : legacy === "true" ? "dark" : "light";
          }
          var mode =
            pref === "system"
              ? window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
                ? "dark"
                : "light"
              : pref;
          // Single-mode themes ignore the switch (keep in sync with the registry).
          var SINGLE = { dracula: "dark", oneDark: "dark", oneLight: "light", modusVivendi: "dark" };
          if (SINGLE[theme]) mode = SINGLE[theme];
          var root = document.documentElement;
          root.classList.toggle("dark", mode === "dark");
          root.dataset.theme = theme;
          root.dataset.mode = mode;
          root.dataset.themePref = pref;
        } catch (e) {
          /* storage blocked — fall back to defaults */
        }
      })();
