// Safari can allow page magnification even when the viewport has a maximum.
// Leave ordinary taps, range drags, scrolling and the canvas camera alone.
if (!document.documentElement?.hasAttribute('data-reading-page')) {
  const preventPageZoom = event => { if (event.cancelable) event.preventDefault(); };
  for (const name of ['gesturestart', 'gesturechange', 'dblclick']) {
    document.addEventListener(name, preventPageZoom, { passive: false, capture: true });
  }
  document.addEventListener('touchmove', event => {
    if (event.touches.length > 1) preventPageZoom(event);
  }, { passive: false, capture: true });
}

// Public pages share the root worker. Saved settlement data remains untouched.
if ('serviceWorker' in navigator) {
  let wasControlled = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (wasControlled && !reloading) {
      reloading = true;
      location.reload();
    }
    wasControlled = Boolean(navigator.serviceWorker.controller);
  });
  navigator.serviceWorker.register('/sw.js', {
    scope: '/',
    updateViaCache: 'none',
  }).then(registration => {
    registration.update().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) registration.update().catch(() => {});
    });
  }).catch(() => {});
}
