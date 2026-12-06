/** Update the existing progress slot without inserting or removing a box. */
export function setProgress(element, active, value = null) {
  element.style.visibility = active ? 'visible' : 'hidden';
  element.setAttribute('aria-hidden', String(!active));
  if (active && value === null) element.removeAttribute('value');
  else element.value = active ? Math.max(0, Math.min(1, value)) : 0;
}

/** Keep dynamic messages in a fixed, single-line slot, with full text on hover. */
export function setStatusText(element, message) {
  element.textContent = message;
  element.title = message;
}
