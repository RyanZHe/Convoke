const CLOSE_PATHS = '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>';

export function closeIcon(size = 14) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CLOSE_PATHS}</svg>`;
}

export function setCloseIcon(button, size = 14) {
  button.innerHTML = closeIcon(size);
  return button;
}
