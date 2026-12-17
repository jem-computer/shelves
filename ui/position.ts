// Keep only coordinates in this tab, never content or references to old DOM.
type Place = {
  top: number;
  left: number;
  line?: { path: number[]; offset: number; inset: number };
};
const places = new Map<string, Place>();

function caretAt(x: number, y: number) {
  const caret = document.caretPositionFromPoint?.(x, y);
  if (caret) return caret;
  // Older WKWebView releases expose the Range-based API.
  const range = document.caretRangeFromPoint?.(x, y);
  if (range)
    return { offsetNode: range.startContainer, offset: range.startOffset };
}

function visibleLine(root: HTMLElement, top: number) {
  const rect = root.getBoundingClientRect();
  const caret = caretAt(rect.left + rect.width / 3, top + 14);
  if (
    !caret ||
    caret.offsetNode.nodeType !== Node.TEXT_NODE ||
    !root.contains(caret.offsetNode)
  )
    return;
  const path: number[] = [];
  let node = caret.offsetNode;
  while (node !== root && node.parentNode) {
    path.unshift(
      Array.prototype.indexOf.call(node.parentNode.childNodes, node),
    );
    node = node.parentNode;
  }
  const range = document.createRange();
  range.setStart(caret.offsetNode, caret.offset);
  return {
    path,
    offset: caret.offset,
    inset: range.getBoundingClientRect().top - top,
  };
}

export function followPosition(root: HTMLElement, key: string) {
  const pane = root.parentElement!;
  // Layout can clamp scrollTop and fire scroll before ResizeObserver. Don't
  // overwrite the old line with the clamped position in the new geometry.
  let height = 0,
    width = 0;
  function remember() {
    if (height !== pane.scrollHeight || width !== pane.scrollWidth) return;
    if (!pane.isConnected || !pane.clientHeight) return;
    places.delete(key);
    places.set(key, {
      top: pane.scrollTop / pane.scrollHeight,
      left: pane.scrollLeft / pane.scrollWidth,
      line: pane.scrollTop
        ? visibleLine(root, pane.getBoundingClientRect().top)
        : undefined,
    });
    if (places.size > 32) places.delete(places.keys().next().value!);
  }
  function restore() {
    height = pane.scrollHeight;
    width = pane.scrollWidth;
    const place = places.get(key);
    if (!place) return;
    pane.scrollLeft = place.left * pane.scrollWidth;
    const line = place.line;
    if (line) {
      let node: Node | undefined = root;
      for (const index of line.path) node = node?.childNodes[index];
      if (node instanceof Text && line.offset <= node.length) {
        const range = document.createRange();
        range.setStart(node, line.offset);
        pane.scrollTop +=
          range.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          line.inset;
        return;
      }
    }
    pane.scrollTop = place.top * pane.scrollHeight;
  }
  const observer = new ResizeObserver(restore);
  observer.observe(root);
  observer.observe(pane);
  pane.addEventListener("scroll", remember);
  return () => {
    observer.disconnect();
    pane.removeEventListener("scroll", remember);
  };
}
