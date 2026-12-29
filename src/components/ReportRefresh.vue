<template>
  <button type="button" title="Refresh" aria-label="Refresh">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M20 10a8 8 0 1 0-.8 6M20 4v6h-6" />
    </svg>
  </button>
</template>

<style scoped>
button {
  display: grid;
  place-items: center;
  flex: none;
  width: 27px;
  height: 26px;
  color: var(--text-secondary);
  background: var(--bg-raised);
  border: 1px solid var(--border-default);
  border-radius: var(--r-md);
}
button:hover { background: var(--bg-hover); }
button:disabled { opacity: .5; cursor: default; }
</style>
