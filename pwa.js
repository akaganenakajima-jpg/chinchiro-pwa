// Both pages share an offline cache. Saved settlement data remains untouched.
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
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(registration => {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) registration.update().catch(() => {});
    });
  }).catch(() => {});
}
