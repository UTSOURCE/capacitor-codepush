(() => {
    if (window !== window.top) return;
    const navigation = new URL(window.location.href).searchParams.get("codePushNavigation");
    const bridge = window.Capacitor;
    if (!navigation || !bridge || typeof bridge.nativePromise !== "function") return;
    const send = bridge.nativePromise;
    bridge.nativePromise = function (plugin, method, options) {
        if (plugin === "CodePush" && method === "notifyApplicationReady" && options?.navigation == null) {
            options = { ...options, navigation };
        }
        return send.call(this, plugin, method, options);
    };
})();
