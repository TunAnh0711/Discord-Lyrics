(function () {
    try {
        if (window.opener && !window.opener.closed) {
            window.close();
        }
    } catch {
        // Ignore cross-window errors
    }
})();
