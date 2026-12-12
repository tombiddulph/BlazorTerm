// Registers the portfolio service worker. It has no dependencies and is safe
// to load on every page: registration failures are logged and ignored.
(function () {
    'use strict';

    if (!('serviceWorker' in navigator)) return;

    var localHosts = ['localhost', '127.0.0.1', '::1', '[::1]'];
    var isSecure = location.protocol === 'https:' || localHosts.indexOf(location.hostname) !== -1;
    if (!isSecure) return;

    function register() {
        navigator.serviceWorker.register('/sw.js', {
            scope: '/',
            updateViaCache: 'none'
        }).then(function (registration) {
            window.blazorTermPwa = { registration: registration };

            // Look for a new worker when the user comes back to the tab or the
            // connection returns. The worker activates itself on install.
            function checkForUpdate() {
                if (document.visibilityState === 'visible') {
                    registration.update().catch(function () { });
                }
            }

            document.addEventListener('visibilitychange', checkForUpdate);
            window.addEventListener('online', checkForUpdate);
        }).catch(function (error) {
            console.warn('Portfolio service worker registration failed.', error);
        });
    }

    if (document.readyState === 'complete') {
        register();
    } else {
        window.addEventListener('load', register, { once: true });
    }
})();
