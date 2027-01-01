/*!
 * Gomo6 WebApp SDK — canonical Gomo6 WebApp API with a legacy
 * Telegram.WebApp compatibility alias for existing Telegram Mini Apps.
 * Served at /webapp-sdk.js so any Web App can include:
 *   <script src="https://gomo6.wtf/webapp-sdk.js"></script>
 * then use window.Gomo6.WebApp.
 */
(function () {
  "use strict";
  var existing = (window.Gomo6 && window.Gomo6.WebApp) || (window.Telegram && window.Telegram.WebApp);
  if (existing && existing.__gomo6) return;

  function parseJson(value, fallback) {
    if (!value) return fallback;
    try { return JSON.parse(value); } catch (_) { return fallback; }
  }
  function hashParams() {
    try { return new URLSearchParams(window.location.hash ? window.location.hash.slice(1) : ""); }
    catch (_) { return new URLSearchParams(); }
  }
  function searchParams() {
    try { return new URLSearchParams(window.location.search || ""); }
    catch (_) { return new URLSearchParams(); }
  }
  var hp = hashParams();
  var sp = searchParams();
  // Canonical hash keys are g6WebApp*; legacy tgWebApp* keys stay accepted
  // as input aliases for existing Telegram Mini Apps.
  var LEGACY_PARAMS = {
    g6WebAppData: "tgWebAppData",
    g6WebAppStartParam: "tgWebAppStartParam",
    g6WebAppVersion: "tgWebAppVersion",
    g6WebAppPlatform: "tgWebAppPlatform",
    g6WebAppThemeParams: "tgWebAppThemeParams"
  };
  function param(name) {
    var v = hp.get(name);
    if (v === null || v === "") v = sp.get(name);
    if ((v === null || v === "") && LEGACY_PARAMS[name]) {
      v = hp.get(LEGACY_PARAMS[name]);
      if (v === null || v === "") v = sp.get(LEGACY_PARAMS[name]);
    }
    return v == null ? "" : v;
  }

  function parseInitDataUnsafe(raw) {
    var out = {};
    if (!raw) return out;
    var idp = new URLSearchParams(raw);
    idp.forEach(function (value, key) {
      if (key === "user" || key === "chat" || key === "receiver") {
        out[key] = parseJson(value, null);
      } else if (key === "auth_date" || key === "exp" || key === "can_send_after") {
        var n = Number(value);
        out[key] = Number.isFinite(n) ? n : value;
      } else {
        out[key] = value;
      }
    });
    return out;
  }
  var initData = param("g6WebAppData");
  var initDataUnsafe = parseInitDataUnsafe(initData);
  if (!initDataUnsafe.start_param) {
    initDataUnsafe.start_param = param("g6WebAppStartParam") || sp.get("startapp") || undefined;
  }
  var startParam = initDataUnsafe.start_param || param("g6WebAppStartParam") || "";
  var version = param("g6WebAppVersion") || "6.0";
  var platform = param("g6WebAppPlatform") || "web";
  var themeParams = parseJson(param("g6WebAppThemeParams"), {}) || {};

  var eventHandlers = {};
  var debugEvents = [];
  window.__GOMO6_WEBAPP_EVENTS__ = debugEvents;

  function emit(eventType, eventData) {
    var handlers = eventHandlers[eventType];
    if (!handlers) return;
    handlers.slice().forEach(function (fn) {
      try { fn(eventData); } catch (err) { console.error("[Gomo6.WebApp] " + eventType + " handler:", err); }
    });
  }
  function post(eventType, eventData) {
    var payload = { eventType: eventType };
    if (eventData !== undefined) payload.eventData = eventData;
    debugEvents.push(payload);
    if (debugEvents.length > 100) debugEvents.shift();
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(JSON.stringify(payload), "*");
      }
    } catch (_) { /* ignore */ }
  }

  function applyTheme(nextTheme, nextScheme) {
    if (nextTheme && typeof nextTheme === "object") {
      themeParams = nextTheme;
      Object.keys(themeParams).forEach(function (key) {
        if (typeof themeParams[key] === "string") {
          var cssName = key.replace(/_/g, "-");
          document.documentElement.style.setProperty("--g6-theme-" + cssName, themeParams[key]);
          document.documentElement.style.setProperty("--tg-theme-" + cssName, themeParams[key]);
        }
      });
    }
    if (nextScheme === "light" || nextScheme === "dark") colorScheme = nextScheme;
  }

  var colorScheme = param("tgColorScheme") || "";
  if (!colorScheme) {
    var bg = String((themeParams && themeParams.bg_color) || "").toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(bg)) {
      var r = parseInt(bg.slice(1, 3), 16), g = parseInt(bg.slice(3, 5), 16), b = parseInt(bg.slice(5, 7), 16);
      colorScheme = (0.299 * r + 0.587 * g + 0.114 * b) < 128 ? "dark" : "light";
    } else {
      colorScheme = (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
    }
  }
  document.documentElement.style.setProperty("--g6-color-scheme", colorScheme);
  document.documentElement.style.setProperty("--tg-color-scheme", colorScheme);
  applyTheme(themeParams, colorScheme);

  var viewportHeight = window.innerHeight || 0;
  var viewportStableHeight = viewportHeight;
  function applyViewport(height, stable) {
    if (typeof height === "number") viewportHeight = height;
    if (typeof stable === "number") viewportStableHeight = stable;
    document.documentElement.style.setProperty("--g6-viewport-height", viewportHeight + "px");
    document.documentElement.style.setProperty("--g6-viewport-stable-height", viewportStableHeight + "px");
    document.documentElement.style.setProperty("--tg-viewport-height", viewportHeight + "px");
    document.documentElement.style.setProperty("--tg-viewport-stable-height", viewportStableHeight + "px");
  }
  applyViewport(viewportHeight, viewportStableHeight);
  var viewportTimer = null;
  window.addEventListener("resize", function () {
    viewportHeight = window.innerHeight || 0;
    applyViewport(viewportHeight, viewportStableHeight);
    if (viewportTimer) clearTimeout(viewportTimer);
    viewportTimer = setTimeout(function () {
      viewportStableHeight = window.innerHeight || 0;
      applyViewport(viewportHeight, viewportStableHeight);
      emit("viewportChanged", { isStateStable: true });
    }, 120);
  });

  function versionAtLeast(required) {
    var a = String(version).split(".").map(Number);
    var b = String(required).split(".").map(Number);
    for (var i = 0; i < Math.max(a.length, b.length); i++) {
      var av = a[i] || 0, bv = b[i] || 0;
      if (av > bv) return true;
      if (av < bv) return false;
    }
    return true;
  }

  function makeButton(kind) {
    var setupEvent = kind === "main" ? "web_app_setup_main_button" : "web_app_setup_secondary_button";
    var pressEvent = kind === "main" ? "main_button_pressed" : "secondary_button_pressed";
    var clickEvent = kind === "main" ? "mainButtonClicked" : "secondaryButtonClicked";
    var state = { text: "", color: undefined, text_color: undefined, is_active: true, is_visible: false, is_progress_visible: false };
    var clickHandlers = [];
    function publish() {
      post(setupEvent, {
        text: state.text,
        color: state.color,
        text_color: state.text_color,
        is_active: state.is_active,
        is_visible: state.is_visible,
        is_progress_visible: state.is_progress_visible
      });
    }
    var button = {
      get isVisible() { return state.is_visible; },
      get isActive() { return state.is_active; },
      get isProgressVisible() { return state.is_progress_visible; },
      get text() { return state.text; },
      get color() { return state.color || ""; },
      get textColor() { return state.text_color || ""; },
      setText: function (text) { state.text = String(text == null ? "" : text); publish(); return button; },
      onClick: function (cb) { if (typeof cb === "function" && clickHandlers.indexOf(cb) < 0) clickHandlers.push(cb); return button; },
      offClick: function (cb) { var i = clickHandlers.indexOf(cb); if (i >= 0) clickHandlers.splice(i, 1); return button; },
      show: function () { state.is_visible = true; publish(); return button; },
      hide: function () { state.is_visible = false; publish(); return button; },
      enable: function () { state.is_active = true; publish(); return button; },
      disable: function () { state.is_active = false; publish(); return button; },
      showProgress: function (leaveActive) {
        state.is_progress_visible = true;
        if (leaveActive === false) state.is_active = false;
        publish();
        return button;
      },
      hideProgress: function () { state.is_progress_visible = false; state.is_active = true; publish(); return button; },
      setParams: function (params) {
        if (!params) return button;
        if (typeof params.text === "string") state.text = params.text;
        if (typeof params.color === "string") state.color = params.color;
        if (typeof params.text_color === "string") state.text_color = params.text_color;
        if (typeof params.is_active === "boolean") state.is_active = params.is_active;
        if (typeof params.is_visible === "boolean") state.is_visible = params.is_visible;
        if (typeof params.is_progress_visible === "boolean") state.is_progress_visible = params.is_progress_visible;
        publish();
        return button;
      }
    };
    return {
      button: button,
      press: function () {
        clickHandlers.slice().forEach(function (fn) {
          try { fn(); } catch (err) { console.error("[Gomo6.WebApp] " + pressEvent + ":", err); }
        });
        emit(clickEvent);
      }
    };
  }

  var pendingInvoices = [];
  var main = makeButton("main");
  var secondary = makeButton("secondary");
  var backHandlers = [];
  var backVisible = false;

  var BackButton = {
    get isVisible() { return backVisible; },
    show: function () { backVisible = true; post("web_app_setup_back_button", { is_visible: true }); return BackButton; },
    hide: function () { backVisible = false; post("web_app_setup_back_button", { is_visible: false }); return BackButton; },
    onClick: function (cb) { if (typeof cb === "function" && backHandlers.indexOf(cb) < 0) backHandlers.push(cb); return BackButton; },
    offClick: function (cb) { var i = backHandlers.indexOf(cb); if (i >= 0) backHandlers.splice(i, 1); return BackButton; }
  };

  var HapticFeedback = {
    impactOccurred: function () { try { if (navigator.vibrate) navigator.vibrate(8); } catch (_) {} return HapticFeedback; },
    notificationOccurred: function () { try { if (navigator.vibrate) navigator.vibrate(18); } catch (_) {} return HapticFeedback; },
    selectionChanged: function () { try { if (navigator.vibrate) navigator.vibrate(4); } catch (_) {} return HapticFeedback; }
  };

  // CloudStorage: synced via the Gomo6 host bridge (bot_id + user_id on the
  // server); standalone (opened outside the host) falls back to localStorage.
  var CLOUD_PREFIX = "gomo6-webapp-cloud:";
  function cloudKey(key) { return CLOUD_PREFIX + String(key); }
  function callbackDone(cb, err, result) { if (typeof cb === "function") { try { cb(err || null, result); } catch (e) { console.error(e); } } }
  function callCallback(cb) {
    if (typeof cb !== "function") return;
    var args = Array.prototype.slice.call(arguments, 1);
    try { cb.apply(null, args); } catch (e) { console.error(e); }
  }
  var cloudSeq = 0;
  var pendingCloud = {};
  function isEmbedded() { return !!(window.parent && window.parent !== window); }
  function cloudBridgeRequest(op, payload, cb) {
    if (!isEmbedded()) return false;
    var requestId = "cs-" + (++cloudSeq) + "-" + Date.now();
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      delete pendingCloud[requestId];
      cb("timeout", null);
    }, 10000);
    pendingCloud[requestId] = function (error, result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      delete pendingCloud[requestId];
      cb(error || null, result || {});
    };
    var data = { requestId: requestId, op: op };
    if (payload) Object.keys(payload).forEach(function (k) { data[k] = payload[k]; });
    post("web_app_cloud_storage", data);
    return true;
  }
  var CloudStorage = {
    setItem: function (key, value, cb) {
      if (cloudBridgeRequest("set", { key: String(key), value: String(value) }, function (error, result) {
        callbackDone(cb, error, error ? false : !!(result && result.ok !== false));
      })) return;
      try { window.localStorage.setItem(cloudKey(key), String(value)); callbackDone(cb, null, true); }
      catch (e) { callbackDone(cb, String(e.message || e), false); }
    },
    getItem: function (key, cb) {
      if (cloudBridgeRequest("get", { key: String(key) }, function (error, result) {
        var value = result && Object.prototype.hasOwnProperty.call(result, "value") ? result.value : null;
        callbackDone(cb, error, value);
      })) return;
      try { callbackDone(cb, null, window.localStorage.getItem(cloudKey(key))); }
      catch (e) { callbackDone(cb, String(e.message || e), null); }
    },
    getItems: function (keys, cb) {
      var list = (keys || []).map(String);
      if (cloudBridgeRequest("get_many", { keys: list }, function (error, result) {
        callbackDone(cb, error, (result && result.values) || {});
      })) return;
      var out = {};
      try { list.forEach(function (k) { out[k] = window.localStorage.getItem(cloudKey(k)); }); callbackDone(cb, null, out); }
      catch (e) { callbackDone(cb, String(e.message || e), {}); }
    },
    removeItem: function (key, cb) {
      if (cloudBridgeRequest("remove", { key: String(key) }, function (error, result) {
        callbackDone(cb, error, error ? false : !!(result && result.ok !== false));
      })) return;
      try { window.localStorage.removeItem(cloudKey(key)); callbackDone(cb, null, true); }
      catch (e) { callbackDone(cb, String(e.message || e), false); }
    },
    removeItems: function (keys, cb) {
      var list = (keys || []).map(String);
      if (cloudBridgeRequest("remove_many", { keys: list }, function (error, result) {
        callbackDone(cb, error, error ? false : !!(result && result.ok !== false));
      })) return;
      try { list.forEach(function (k) { window.localStorage.removeItem(cloudKey(k)); }); callbackDone(cb, null, true); }
      catch (e) { callbackDone(cb, String(e.message || e), false); }
    },
    getKeys: function (cb) {
      if (cloudBridgeRequest("get_keys", {}, function (error, result) {
        callbackDone(cb, error, (result && result.keys) || []);
      })) return;
      var out = [];
      try {
        for (var i = 0; i < window.localStorage.length; i++) {
          var k = window.localStorage.key(i);
          if (k && k.indexOf(CLOUD_PREFIX) === 0) out.push(k.slice(CLOUD_PREFIX.length));
        }
        callbackDone(cb, null, out);
      } catch (e) { callbackDone(cb, String(e.message || e), []); }
    }
  };

  var isExpanded = false;
  var isActive = true;
  var isFullscreen = false;
  var isOrientationLocked = false;
  var headerColor = "";
  var backgroundColor = "";
  var bottomBarColor = "";
  var closingConfirmation = false;
  var safeAreaInset = { top: 0, bottom: 0, left: 0, right: 0 };
  var contentSafeAreaInset = { top: 0, bottom: 0, left: 0, right: 0 };
  var pendingPopups = {};
  var pendingRefresh = {};
  var pendingClipboard = {};
  var pendingDownloads = {};
  var bridgeSeq = 0;
  function nextRequestId(prefix) { bridgeSeq += 1; return prefix + "-" + bridgeSeq + "-" + Date.now(); }
  function normalizeInsets(value) {
    if (!value || typeof value !== "object") return { top: 0, bottom: 0, left: 0, right: 0 };
    return {
      top: Number(value.top) || 0,
      bottom: Number(value.bottom) || 0,
      left: Number(value.left) || 0,
      right: Number(value.right) || 0
    };
  }
  function copyInsets(value) {
    return { top: value.top, bottom: value.bottom, left: value.left, right: value.right };
  }

  var webApp = {
    __gomo6: true,
    initData: initData,
    initDataUnsafe: initDataUnsafe,
    version: version,
    platform: platform,
    get colorScheme() { return colorScheme; },
    get themeParams() { return themeParams; },
    get isActive() { return isActive; },
    get isExpanded() { return isExpanded; },
    get viewportHeight() { return viewportHeight; },
    get viewportStableHeight() { return viewportStableHeight; },
    get headerColor() { return headerColor; },
    get backgroundColor() { return backgroundColor; },
    get bottomBarColor() { return bottomBarColor; },
    get isClosingConfirmationEnabled() { return closingConfirmation; },
    get isVerticalSwipesEnabled() { return true; },
    get isFullscreen() { return isFullscreen; },
    get isOrientationLocked() { return isOrientationLocked; },
    get safeAreaInset() { return copyInsets(safeAreaInset); },
    get contentSafeAreaInset() { return copyInsets(contentSafeAreaInset); },
    MainButton: main.button,
    SecondaryButton: secondary.button,
    BackButton: BackButton,
    HapticFeedback: HapticFeedback,
    CloudStorage: CloudStorage,
    isVersionAtLeast: versionAtLeast,
    ready: function () { post("web_app_ready"); post("web_app_request_viewport"); return webApp; },
    expand: function () { isExpanded = true; post("web_app_expand"); return webApp; },
    close: function () { post("web_app_close"); return webApp; },
    requestFullscreen: function () { isFullscreen = true; post("web_app_request_fullscreen"); return webApp; },
    exitFullscreen: function () { isFullscreen = false; post("web_app_exit_fullscreen"); return webApp; },
    lockOrientation: function () { isOrientationLocked = true; return webApp; },
    unlockOrientation: function () { isOrientationLocked = false; return webApp; },
    /** Gomo6 extension: re-issues signed initData from the host (long forms). */
    refreshInitData: function () {
      if (!isEmbedded()) return Promise.reject(new Error("refreshInitData is only available inside Gomo6"));
      var requestId = nextRequestId("ri");
      return new Promise(function (resolve, reject) {
        pendingRefresh[requestId] = { resolve: resolve, reject: reject };
        post("web_app_refresh_init_data", { requestId: requestId });
      });
    },
    /** Clipboard read over the host bridge (works even without iframe clipboard permission). */
    readTextFromClipboard: function (callback) {
      if (!isEmbedded()) {
        if (navigator.clipboard && navigator.clipboard.readText) {
          return navigator.clipboard.readText().then(function (text) {
            callCallback(callback, text);
            return text;
          }).catch(function (err) {
            callCallback(callback, null);
            throw err;
          });
        }
        callCallback(callback, null);
        return Promise.resolve(null);
      }
      var requestId = nextRequestId("cb");
      return new Promise(function (resolve, reject) {
        pendingClipboard[requestId] = { callback: callback, resolve: resolve, reject: reject };
        post("web_app_read_text_from_clipboard", { requestId: requestId });
      });
    },
    /** Asks the host to download a file URL (falls back to a new tab). */
    downloadFile: function (params, callback) {
      params = params || {};
      var url = String(params.url || "").trim();
      var fileName = String(params.file_name || params.filename || "").trim();
      if (!/^https?:\/\//i.test(url)) {
        var invalidErr = new Error("downloadFile url must be http(s)");
        callCallback(callback, "failed");
        return Promise.reject(invalidErr);
      }
      if (!isEmbedded()) {
        var opened = false;
        try { opened = !!window.open(url, "_blank", "noopener,noreferrer"); } catch (_) {}
        var localStatus = opened ? "downloading" : "failed";
        callCallback(callback, localStatus);
        return Promise.resolve(localStatus);
      }
      var requestId = nextRequestId("dl");
      return new Promise(function (resolve) {
        pendingDownloads[requestId] = { callback: callback, resolve: resolve };
        post("web_app_download_file", { requestId: requestId, url: url, file_name: fileName });
      });
    },
    /** Gomo6 extension: native share sheet / copy-link fallback. */
    shareToStory: function (mediaUrl, params) {
      var href = String(mediaUrl || "").trim();
      if (!href) return webApp;
      post("web_app_share_to_story", { url: href, params: params || {} });
      return webApp;
    },
    sendData: function (data) {
      var text = String(data == null ? "" : data);
      var size = 0;
      try { size = new TextEncoder().encode(text).length; } catch (_) { size = unescape(encodeURIComponent(text)).length; }
      if (size > 4096) throw new Error("WebApp data exceeds 4096 bytes");
      post("web_app_data_send", { data: text });
      return webApp;
    },
    openLink: function (url, options) {
      var href = String(url || "").trim();
      if (!/^https?:\/\//i.test(href)) throw new Error("openLink url must be http(s)");
      post("web_app_open_link", { url: href, options: options || null });
      return webApp;
    },
    openTelegramLink: function (url) {
      var href = String(url || "").trim();
      if (!href) return webApp;
      post("web_app_open_telegram_link", { url: href });
      return webApp;
    },
    switchInlineQuery: function (query) { post("web_app_switch_inline_query", { query: String(query || "") }); return webApp; },
    setHeaderColor: function (color) { headerColor = String(color || ""); post("web_app_set_header_color", { color: headerColor }); return webApp; },
    setBackgroundColor: function (color) { backgroundColor = String(color || ""); post("web_app_set_background_color", { color: backgroundColor }); return webApp; },
    setBottomBarColor: function (color) { bottomBarColor = String(color || ""); post("web_app_set_bottom_bar_color", { color: bottomBarColor }); return webApp; },
    enableClosingConfirmation: function () { closingConfirmation = true; post("web_app_enable_closing_confirmation"); return webApp; },
    disableClosingConfirmation: function () { closingConfirmation = false; post("web_app_disable_closing_confirmation"); return webApp; },
    enableVerticalSwipes: function () { return webApp; },
    disableVerticalSwipes: function () { return webApp; },
    onEvent: function (eventType, handler) {
      if (!eventHandlers[eventType]) eventHandlers[eventType] = [];
      if (typeof handler === "function" && eventHandlers[eventType].indexOf(handler) < 0) eventHandlers[eventType].push(handler);
      return webApp;
    },
    offEvent: function (eventType, handler) {
      var list = eventHandlers[eventType];
      if (!list) return webApp;
      var i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
      return webApp;
    },
    showAlert: function (message, callback) {
      var text = String(message == null ? "" : message);
      if (!isEmbedded()) {
        try { window.alert(text); } catch (_) {}
        callCallback(callback);
        emit("popupClosed", { button_id: null });
        return webApp;
      }
      var requestId = nextRequestId("popup");
      pendingPopups[requestId] = { kind: "alert", callback: callback };
      post("web_app_show_popup", {
        requestId: requestId,
        title: "",
        message: text,
        buttons: [{ id: "ok", type: "ok", text: "ОК" }]
      });
      return webApp;
    },
    showConfirm: function (message, callback) {
      var text = String(message == null ? "" : message);
      if (!isEmbedded()) {
        var localOk = false;
        try { localOk = window.confirm(text); } catch (_) {}
        callCallback(callback, localOk);
        emit("popupClosed", { button_id: localOk ? "ok" : "cancel" });
        return webApp;
      }
      var requestId = nextRequestId("popup");
      pendingPopups[requestId] = { kind: "confirm", callback: callback };
      post("web_app_show_popup", {
        requestId: requestId,
        title: "",
        message: text,
        buttons: [
          { id: "ok", type: "ok", text: "ОК" },
          { id: "cancel", type: "close", text: "Отмена" }
        ]
      });
      return webApp;
    },
    showPopup: function (params, callback) {
      params = params || {};
      var title = String(params.title || "");
      var message = String(params.message || "");
      var rawButtons = Array.isArray(params.buttons) && params.buttons.length
        ? params.buttons
        : [{ id: "ok", type: "default", text: "ОК" }];
      var buttons = rawButtons.slice(0, 12).map(function (btn, index) {
        var b = btn && typeof btn === "object" ? btn : {};
        return {
          id: b.id != null ? String(b.id) : String(index),
          type: typeof b.type === "string" ? b.type : "default",
          text: String(b.text != null ? b.text : "ОК")
        };
      });
      if (!isEmbedded()) {
        var chosen = null;
        var ok = false;
        try {
          if (buttons.length >= 2) {
            ok = window.confirm((title ? title + "\n\n" : "") + message + "\n\nOK: " + buttons[0].text + "\nCancel: " + buttons[1].text);
            chosen = ok ? buttons[0] : buttons[1];
          } else {
            window.alert((title ? title + "\n\n" : "") + message);
            chosen = buttons[0];
          }
        } catch (_) {}
        var chosenId = chosen ? chosen.id : null;
        callCallback(callback, chosenId);
        emit("popupClosed", { button_id: chosenId });
        return webApp;
      }
      var requestId = nextRequestId("popup");
      pendingPopups[requestId] = { kind: "popup", callback: callback };
      post("web_app_show_popup", { requestId: requestId, title: title, message: message, buttons: buttons });
      return webApp;
    },
    openInvoice: function (url, callback) {
      var href = String(url == null ? "" : url).trim();
      if (!href) {
        callCallback(callback, "failed");
        emit("invoiceClosed", { url: href, status: "failed" });
        return webApp;
      }
      if (typeof callback === "function") pendingInvoices.push({ url: href, callback: callback });
      post("web_app_open_invoice", { url: href });
      return webApp;
    },
    /** Gomo6 extension: open the native Drops payment sheet for a payment_id. */
    openDropsPayment: function (paymentId, callback) {
      return webApp.openInvoice("g6://drops?id=" + encodeURIComponent(String(paymentId == null ? "" : paymentId)), callback);
    }
  };

  window.addEventListener("message", function (event) {
    if (!event.data) return;
    var payload = event.data;
    if (typeof payload === "string") payload = parseJson(payload, null);
    if (!payload || typeof payload !== "object" || typeof payload.eventType !== "string") return;
    var type = payload.eventType;
    var data = payload.eventData;
    switch (type) {
      case "theme_changed":
        if (data) applyTheme(data.themeParams, data.colorScheme);
        document.documentElement.style.setProperty("--tg-color-scheme", colorScheme);
        emit("themeChanged");
        break;
      case "viewport_changed":
        if (data) {
          applyViewport(data.height, data.height);
          if (typeof data.isExpanded === "boolean") isExpanded = data.isExpanded;
          if (typeof data.isFullscreen === "boolean") isFullscreen = data.isFullscreen;
          if (data.safeAreaInset) safeAreaInset = normalizeInsets(data.safeAreaInset);
          if (data.contentSafeAreaInset) contentSafeAreaInset = normalizeInsets(data.contentSafeAreaInset);
        }
        emit("viewportChanged", data || {});
        break;
      case "fullscreen_changed":
        if (data && typeof data.isFullscreen === "boolean") {
          isFullscreen = data.isFullscreen;
        } else if (data && typeof data.is_fullscreen === "boolean") {
          isFullscreen = data.is_fullscreen;
        }
        emit("fullscreenChanged", { isFullscreen: isFullscreen });
        break;
      case "popup_closed": {
        var pid = data && typeof data.requestId === "string" ? data.requestId : "";
        var pop = pid ? pendingPopups[pid] : null;
        if (pid) delete pendingPopups[pid];
        var chosenId = data && data.button_id != null ? String(data.button_id) : null;
        if (pop) {
          if (pop.kind === "alert") callCallback(pop.callback);
          else if (pop.kind === "confirm") callCallback(pop.callback, chosenId === "ok");
          else callCallback(pop.callback, chosenId);
        }
        emit("popupClosed", { button_id: chosenId });
        break;
      }
      case "init_data_refreshed": {
        var rid = data && typeof data.requestId === "string" ? data.requestId : "";
        var pending = rid ? pendingRefresh[rid] : null;
        if (rid) delete pendingRefresh[rid];
        if (!pending) break;
        if (data && data.error) {
          pending.reject(new Error(String(data.error)));
        } else if (data && typeof data.initData === "string") {
          initData = data.initData;
          initDataUnsafe = parseInitDataUnsafe(initData);
          if (!initDataUnsafe.start_param && startParam) initDataUnsafe.start_param = startParam;
          emit("initDataRefreshed", initData);
          pending.resolve(initData);
        } else {
          pending.reject(new Error("initData refresh returned no data"));
        }
        break;
      }
      case "clipboard_text_received": {
        var cid = data && typeof data.requestId === "string" ? data.requestId : "";
        var clip = cid ? pendingClipboard[cid] : null;
        if (cid) delete pendingClipboard[cid];
        if (!clip) break;
        if (data && data.error) {
          callCallback(clip.callback, null);
          clip.reject(new Error(String(data.error)));
        } else {
          var clipText = data && typeof data.text === "string" ? data.text : "";
          callCallback(clip.callback, clipText);
          clip.resolve(clipText);
        }
        break;
      }
      case "download_file_result": {
        var did = data && typeof data.requestId === "string" ? data.requestId : "";
        var dl = did ? pendingDownloads[did] : null;
        if (did) delete pendingDownloads[did];
        if (!dl) break;
        var dlStatus = data && typeof data.status === "string" ? data.status : "failed";
        callCallback(dl.callback, dlStatus);
        dl.resolve(dlStatus);
        break;
      }
      case "main_button_pressed":
        main.press();
        break;
      case "secondary_button_pressed":
        secondary.press();
        break;
      case "cloud_storage_result": {
        var rid = data && typeof data.requestId === "string" ? data.requestId : "";
        var entry = rid ? pendingCloud[rid] : null;
        if (entry) entry(data && data.error ? String(data.error) : null, data && data.result ? data.result : {});
        break;
      }
      case "invoice_closed": {
        var invUrl = data && typeof data.url === "string" ? data.url : "";
        var status = data && typeof data.status === "string" ? data.status : "cancelled";
        var idx = -1;
        for (var ii = 0; ii < pendingInvoices.length; ii++) {
          if (!invUrl || pendingInvoices[ii].url === invUrl) { idx = ii; break; }
        }
        var entry = idx >= 0 ? pendingInvoices.splice(idx, 1)[0] : null;
        if (entry) callCallback(entry.callback, status);
        emit("invoiceClosed", { url: invUrl || (entry && entry.url) || "", status: status });
        break;
      }
      case "back_button_pressed":
        backHandlers.slice().forEach(function (fn) {
          try { fn(); } catch (err) { console.error("[Gomo6.WebApp] backButtonClicked:", err); }
        });
        emit("backButtonClicked");
        break;
      case "activated":
        isActive = true;
        emit("activated");
        break;
      case "deactivated":
        isActive = false;
        emit("deactivated");
        break;
      default:
        break;
    }
  });

  document.addEventListener("visibilitychange", function () {
    isActive = !document.hidden;
    emit(isActive ? "activated" : "deactivated");
  });

  window.Gomo6 = window.Gomo6 || {};
  window.Gomo6.WebApp = webApp;
  // Legacy alias for existing Telegram Mini Apps; Gomo6.WebApp is canonical.
  window.Telegram = window.Telegram || {};
  if (!window.Telegram.WebApp || !window.Telegram.WebApp.__gomo6) {
    window.Telegram.WebApp = webApp;
  }
  post("web_app_request_viewport");
})();
