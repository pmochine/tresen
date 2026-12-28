/** Shows a new message or heading and moves the focus to it, so the keyboard and a screen reader go on from there. */
export function reveal(element: HTMLElement | null): void {
  if (!element) return
  element.tabIndex = -1
  // On a long page, the message can be outside the screen.
  element.scrollIntoView({ block: 'center' })
  element.focus({ preventScroll: true })
}
