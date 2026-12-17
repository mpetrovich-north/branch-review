export type SectionTop = {
  path: string
  /** Viewport-relative top of the file section. */
  top: number
}

export type ScrollAnchor = {
  path: string
  /** Section top minus the sticky header bottom. Negative once the section top is under the header. */
  offset: number
}

/**
 * Picks the file at the top of the viewport: the last section whose top is above the sticky
 * header, or the first section when none has reached it. Sections are in DOM order.
 */
export function findScrollAnchor(
  sections: SectionTop[],
  headerBottom: number,
  slop: number,
): ScrollAnchor | null {
  const firstSection = sections[0]
  if (!firstSection) return null
  let anchorSection = firstSection
  for (const section of sections) {
    if (section.top <= headerBottom + slop) anchorSection = section
  }
  const anchor: ScrollAnchor = {
    path: anchorSection.path,
    offset: anchorSection.top - headerBottom,
  }
  return anchor
}

/**
 * Returns the page scroll position that puts the anchor section back at its saved offset
 * below the sticky header.
 */
export function computeScrollTop(
  scrollTop: number,
  anchorOffset: number,
  anchorSectionTop: number,
  headerBottom: number,
): number {
  const sectionShift = anchorSectionTop - headerBottom - anchorOffset
  const nextScrollTop = Math.max(0, scrollTop + sectionShift)
  return nextScrollTop
}

/**
 * Returns the page scroll position that keeps a collapsed file header at its pre-collapse
 * viewport position (or at the sticky threshold when the header was pushed above it).
 */
export function computeCollapseScrollTop(
  scrollTop: number,
  beforeHeaderTop: number,
  afterHeaderTop: number,
  stickyTop: number,
): number {
  const targetHeaderTop = Math.max(beforeHeaderTop, stickyTop)
  const headerShift = afterHeaderTop - targetHeaderTop
  const nextScrollTop = Math.max(0, scrollTop + headerShift)
  return nextScrollTop
}
