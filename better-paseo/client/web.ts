import { Platform } from "react-native";
import { PLUGIN_ROOT_ATTRIBUTE } from "./components/focus-ring";
import { PREVIEW_LIMIT } from "./ui/press-preview-placement";
import {
  PREVIEW_DRAG_SLOP, PREVIEW_EDGE_HIT, PREVIEW_MIN, clampPreview, movePreview, previewCursor, previewEdgeAt, resizePreview,
  type PreviewBox, type PreviewEdge, type PreviewSize,
} from "./ui/preview-frame";
import { SELECTION_BAR_SELECTOR } from "./components/selection-actions";
import { DESKTOP_OVERLAY } from "./ui/tokens/motion";
import { radiusV2 } from "./components/theme-tokens";
import { hasActiveDetailsKeyboard } from "./details/keyboard";

/** Device-only plugin preferences; these never pass through the daemon's settings API. */
export function readDevicePreference(key: string): string | null {
  if (Platform.OS !== "web") throw new Error("Web device storage called on native");
  return localStorage.getItem(key);
}

export function writeDevicePreference(key: string, value: string): void {
  if (Platform.OS !== "web") throw new Error("Web device storage called on native");
  localStorage.setItem(key, value);
}

export { PREVIEW_REVEAL } from "./ui/tokens/motion";

/** The used CSS width, with the fractions React Native Web's onLayout rounds away. */
export function webLayoutWidth(node: unknown): number {
  return Number.parseFloat(getComputedStyle(node as HTMLElement).width);
}

/** Composite board navigation takes DOM focus off the previously clicked card. */
export function focusTaskBoard(node: unknown): void {
  if (Platform.OS !== "web") return;
  (node as HTMLElement | null)?.focus?.({ preventScroll: true });
}

export function keyboardFocusVisible(target: unknown): boolean {
  return Platform.OS !== "web" || (target as Element).matches(":focus-visible");
}

/** Only the card body counts; a nested button keeps its own Enter/Space action. */
/** The task card in focus: its id, host (`hostKeyOf`, empty for the board's own), and provider subagent parent (`null` for real tasks). */
export function focusedTaskCard(node: unknown): { id: string; host: string | null; subagentParentId: string | null } | null {
  const id = focusedTaskCardId(node);
  if (id === null) return null;
  const active = document.activeElement as HTMLElement | null;
  const host = active?.getAttribute?.("data-bctaskhost") ?? "";
  const subParent = active?.getAttribute?.("data-bctasksubparent");
  return {
    id,
    host: host === "" ? null : host,
    subagentParentId: subParent === null || subParent === undefined || subParent === "" ? null : subParent,
  };
}

export function focusedTaskCardId(node: unknown): string | null {
  if (Platform.OS !== "web" || typeof document === "undefined") return null;
  const root = node as HTMLElement | null;
  const active = document.activeElement;
  return root && active && root.contains(active) ? active.getAttribute?.("data-bctaskcard") ?? null : null;
}

/** Option+R refreshes the visible board, including while its more menu is open. */
export function bindBoardRefreshShortcut(node: unknown, refresh: () => void): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined" || !node) return () => {};
  const root = node as HTMLElement;
  const doc = document;
  const keydown = (event: KeyboardEvent) => {
    if (!event.altKey || event.code !== "KeyR" || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing || event.defaultPrevented) return;
    const active = doc.activeElement;
    if (active && active !== doc.body && !root.contains(active)) return;
    if (editable(active) || root.querySelector('[data-testid="task-card-menu"]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) refresh();
  };
  doc.addEventListener("keydown", keydown, true);
  return () => doc.removeEventListener("keydown", keydown, true);
}

/** The selection bar floats outside a preview but acts on its text, so it counts as part of it. */
function onSelectionBar(target: EventTarget | null): boolean {
  return Boolean((target as Element | null)?.closest?.(SELECTION_BAR_SELECTOR));
}

/** Row hover includes child actions and ends even when a leave event is lost. */
export function bindRowHover(node: unknown, enter: () => void, leave: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const element = node as HTMLElement | null;
  if (!element) return () => {};
  const doc = element.ownerDocument;
  const view = doc.defaultView!;
  let active = false;
  let point: { x: number; y: number } | null = null;
  const end = () => {
    if (!active) return;
    active = false;
    doc.removeEventListener("pointermove", checkPointer, true);
    view.removeEventListener("scroll", checkScroll, true);
    view.removeEventListener("blur", end);
    leave();
  };
  const checkPointer = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    point = { x: event.clientX, y: event.clientY };
    if (!element.contains(event.target as Node)) end();
  };
  const checkScroll = () => {
    if (point && !element.contains(doc.elementFromPoint(point.x, point.y))) end();
  };
  const start = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    point = { x: event.clientX, y: event.clientY };
    if (active) return;
    active = true;
    doc.addEventListener("pointermove", checkPointer, true);
    view.addEventListener("scroll", checkScroll, true);
    view.addEventListener("blur", end);
    enter();
  };
  // Native DOM events do not depend on React's synthetic relatedTarget path.
  element.addEventListener("pointerenter", start);
  element.addEventListener("pointermove", start);
  element.addEventListener("pointerleave", end);
  return () => {
    element.removeEventListener("pointerenter", start);
    element.removeEventListener("pointermove", start);
    element.removeEventListener("pointerleave", end);
    end();
  };
}

/** A right click on the element, at its window point; the browser's own menu stays shut. */
/**
 * A keyboard shortcut riding a synthetic `contextmenu` event: the board sends
 * a focused card's menu key this way, and the card runs that row without
 * drawing the menu (`CardContextMenu`'s `shortcut`).
 */
export const MENU_SHORTCUT = "bcMenuShortcut";
export type MenuShortcutEvent = MouseEvent & { [MENU_SHORTCUT]?: string };

export function bindContextMenu(node: unknown, open: (point: { x: number; y: number }, target: EventTarget | null, shortcut?: string) => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const element = node as HTMLElement | null;
  if (typeof element?.addEventListener !== "function") return () => {};
  const handle = (event: MouseEvent) => {
    event.preventDefault();
    open({ x: event.clientX, y: event.clientY }, event.target, (event as MenuShortcutEvent)[MENU_SHORTCUT]);
  };
  element.addEventListener("contextmenu", handle);
  return () => element.removeEventListener("contextmenu", handle);
}

/**
 * Lift an empty box to the top layer at a window point, so a menu hung from
 * it is clipped by no lane and covered by no later card. It stays in the
 * React tree (and the DOM's) where it was rendered.
 */
export function openPointLayer(node: unknown, point: { x: number; y: number }, close: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const element = node as HTMLElement | null;
  if (typeof element?.showPopover !== "function") return () => {};
  element.setAttribute("popover", "manual");
  Object.assign(element.style, {
    position: "fixed", inset: "auto", left: `${point.x}px`, top: `${point.y}px`, width: "0px", height: "0px",
    margin: "0", padding: "0", border: "0", background: "transparent", overflow: "visible",
  });
  element.showPopover();
  const dismiss = bindTouchDismiss(element, close, { allowInsideScroll: true });
  return () => {
    dismiss();
    if (element.matches(":popover-open")) element.hidePopover();
  };
}

/** The text box keeps its intrinsic scroll width even when CSS ellipsizes it. */
export function optionTextClipped(node: unknown): boolean {
  if (Platform.OS !== "web") return false;
  const text = node as HTMLElement | null;
  return !!text && text.scrollWidth > text.clientWidth;
}

/** Lift a question option above the lane, without moving the button's layout slot. */
export function openOptionExpansion(labelNode: unknown, panelNode: unknown, reduced: boolean) {
  const label = labelNode as HTMLElement;
  const panel = panelNode as HTMLElement;
  const button = label.parentElement!;
  const view = panel.ownerDocument.defaultView!;
  let frame = 0;
  let expanded = false;
  panel.setAttribute("popover", "manual");
  Object.assign(panel.style, {
    position: "fixed", inset: "auto", margin: "0", boxSizing: "border-box",
    maxWidth: "none", maxHeight: "none", overflow: "hidden", opacity: "1",
    transition: reduced ? "none" : "width 160ms ease-out, left 160ms ease-out",
  });
  const position = () => {
    const box = button.getBoundingClientRect();
    const width = expanded ? Math.min(label.scrollWidth + box.width - label.clientWidth + 1, view.innerWidth - 16) : box.width;
    const left = expanded ? Math.max(8, Math.min(box.left, view.innerWidth - width - 8)) : box.left;
    Object.assign(panel.style, { width: `${width}px`, height: `${box.height}px`, left: `${left}px`, top: `${box.top}px` });
  };
  panel.showPopover();
  position();
  // Commit the starting width before the next frame changes it.
  panel.getBoundingClientRect();
  view.addEventListener("resize", position);
  view.addEventListener("scroll", position, true);
  return {
    setExpanded(value: boolean) {
      view.cancelAnimationFrame(frame);
      expanded = value;
      frame = view.requestAnimationFrame(position);
    },
    close() {
      view.cancelAnimationFrame(frame);
      view.removeEventListener("resize", position);
      view.removeEventListener("scroll", position, true);
      panel.hidePopover();
    },
  };
}


/**
 * Lift a name tooltip onto the top layer, at the box it already occupies.
 *
 * A code block clips with `overflow: hidden`. The name drawn under its icon
 * is cut off there, and the leftover of its shadow reads as a bar along the
 * block's bottom edge. The popover keeps the name and the shadow outside
 * that clip, and follows the button while the timeline scrolls.
 */
export function pinTooltipLayer(node: unknown, anchor: unknown): () => void {
  if (Platform.OS !== "web") return () => {};
  const panel = node as HTMLElement | null;
  const trigger = anchor as HTMLElement | null;
  if (!panel || !trigger || typeof panel.showPopover !== "function" || typeof panel.getBoundingClientRect !== "function" || typeof trigger.getBoundingClientRect !== "function") return () => {};
  const view = panel.ownerDocument?.defaultView;
  if (!view) return () => {};
  const originalStyle = panel.style.cssText;
  const originalPopover = panel.getAttribute("popover");
  const initial = panel.getBoundingClientRect();
  const origin = trigger.getBoundingClientRect();
  panel.setAttribute("popover", "manual");
  const place = () => {
    const next = trigger.getBoundingClientRect();
    panel.style.left = `${initial.left + next.left - origin.left}px`;
    panel.style.top = `${initial.top + next.top - origin.top}px`;
  };
  Object.assign(panel.style, {
    position: "fixed", inset: "auto", margin: "0", width: `${initial.width}px`,
    overflow: "visible", background: "transparent", border: "0",
  });
  place();
  try {
    panel.showPopover();
  } catch {
    panel.style.cssText = originalStyle;
    if (originalPopover === null) panel.removeAttribute("popover");
    else panel.setAttribute("popover", originalPopover);
    return () => {};
  }
  view.addEventListener("scroll", place, true);
  view.addEventListener("resize", place);
  return () => {
    view.removeEventListener("scroll", place, true);
    view.removeEventListener("resize", place);
    if (panel.matches?.(":popover-open")) panel.hidePopover();
    if (originalPopover === null) panel.removeAttribute("popover");
    else panel.setAttribute("popover", originalPopover);
    panel.style.cssText = originalStyle;
  };
}

/** Keep interactive toolbar details above timeline stacking contexts without moving their React tree. */
export function openToolbarDetailsLayer(
  node: unknown, anchor: unknown, side: "above" | "below", matchBounds?: unknown,
  onPlacement?: (placement: "above" | "below") => void,
  pointer?: { x: number; y: number; offsetX: number; gap: number },
): () => void {
  if (Platform.OS !== "web") return () => {};
  const panel = node as HTMLElement | null;
  const trigger = anchor as HTMLElement | null;
  const bounds = matchBounds as HTMLElement | null | undefined;
  if (!panel || !trigger) return () => {};
  const view = panel.ownerDocument.defaultView!;
  const originalStyle = panel.style.cssText;
  const originalPopover = panel.getAttribute("popover");
  const initial = panel.getBoundingClientRect();
  const offset = initial.left - trigger.getBoundingClientRect().left;
  panel.setAttribute("popover", "manual");
  Object.assign(panel.style, {
    position: "fixed", inset: "auto", margin: "0", border: "0", background: "transparent",
    overflow: "visible", width: pointer ? "max-content" : `${initial.width}px`, maxWidth: "calc(100vw - 16px)",
    maxHeight: `${Math.max(0, view.innerHeight - 16)}px`,
  });
  panel.showPopover();
  const position = () => {
    panel.style.maxHeight = `${Math.max(0, view.innerHeight - 16)}px`;
    const rect = trigger.getBoundingClientRect();
    const matched = bounds?.getBoundingClientRect();
    if (matched) panel.style.width = `${matched.width}px`;
    const { width, height } = panel.getBoundingClientRect();
    const above = (pointer ? pointer.y - pointer.gap : rect.top) - height;
    const below = pointer ? pointer.y + pointer.gap : rect.bottom;
    const fitsAbove = above >= 8;
    const fitsBelow = below + height <= view.innerHeight - 8;
    const placement = side === "above"
      ? (fitsAbove || !fitsBelow ? "above" : "below")
      : (fitsBelow || !fitsAbove ? "below" : "above");
    const top = placement === "above" ? above : below;
    const left = pointer ? pointer.x - pointer.offsetX : matched?.left ?? rect.left + offset;
    panel.style.left = `${Math.max(8, Math.min(left, view.innerWidth - width - 8))}px`;
    panel.style.top = `${Math.max(8, Math.min(top, view.innerHeight - height - 8))}px`;
    onPlacement?.(placement);
  };
  position();
  const observer = new view.ResizeObserver(position);
  observer.observe(panel);
  observer.observe(trigger);
  if (bounds) observer.observe(bounds);
  view.addEventListener("resize", position);
  return () => {
    observer.disconnect();
    view.removeEventListener("resize", position);
    if (panel.matches(":popover-open")) panel.hidePopover();
    if (originalPopover === null) panel.removeAttribute("popover");
    else panel.setAttribute("popover", originalPopover);
    panel.style.cssText = originalStyle;
  };
}

/** Web-only pointer binding; native renderers never inspect a DOM node. */
export function bindPreviewPointer(node: unknown, enter: () => void, leave: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const element = node as HTMLElement | null;
  if (!element) return () => {};
  // Into the selection bar is not a leave; out of it to anywhere else is.
  const exit = (event: MouseEvent) => {
    const bar = event.relatedTarget as HTMLElement | null;
    if (!onSelectionBar(bar)) return leave();
    bar!.addEventListener("mouseleave", (next) => {
      if (!element.contains(next.relatedTarget as Node)) leave();
    }, { once: true });
  };
  element.addEventListener("mouseenter", enter);
  element.addEventListener("mouseleave", exit);
  return () => {
    element.removeEventListener("mouseenter", enter);
    element.removeEventListener("mouseleave", exit);
  };
}

/**
 * Calls `moved` on the pointer's first real move after now, then stops.
 * Scrolling content under a resting pointer sends it no movement.
 */
export function watchNextPointerMove(anchor: unknown, moved: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = (anchor as HTMLElement | null)?.ownerDocument;
  if (!doc) return () => {};
  const onMove = (event: PointerEvent) => {
    if (event.movementX === 0 && event.movementY === 0) return;
    doc.removeEventListener("pointermove", onMove, true);
    moved();
  };
  doc.addEventListener("pointermove", onMove, true);
  return () => doc.removeEventListener("pointermove", onMove, true);
}

/**
 * Calls `leave` on the pointer's first move outside `anchor` and every hover
 * preview panel, then stops; a first move inside either hands over to the
 * usual enter and leave events and stops too.
 */
export function watchPointerOutside(anchor: unknown, leave: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const row = anchor as HTMLElement | null;
  const doc = row?.ownerDocument;
  if (!row || !doc) return () => {};
  const onMove = (event: PointerEvent) => {
    const target = event.target as Element | null;
    const inside = Boolean(target && (row.contains(target) || target.closest?.('[data-testid="hover-preview"]')));
    doc.removeEventListener("pointermove", onMove, true);
    if (!inside) leave();
  };
  doc.addEventListener("pointermove", onMove, true);
  return () => doc.removeEventListener("pointermove", onMove, true);
}

/**
 * A selection inside a closing preview goes with it. The selection bar follows
 * the page's selection, and a panel taken off screen leaves its selection in
 * place without a `selectionchange`, so the bar would stay up over nothing.
 */
export function dropSelectionIn(node: unknown): void {
  if (Platform.OS !== "web") return;
  const element = node as HTMLElement | null;
  const selection = element?.ownerDocument?.defaultView?.getSelection();
  if (selection?.anchorNode && element!.contains(selection.anchorNode)) selection.removeAllRanges();
}

/** Double-clicking the toolbar's title or free space maximizes its preview. */
export function bindPreviewMaximize(node: unknown, maximize: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const toolbar = node as HTMLElement | null;
  if (!toolbar) return () => {};
  const onDoubleClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, [role="button"], a, input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    event.preventDefault();
    event.stopPropagation();
    maximize();
  };
  toolbar.addEventListener("dblclick", onDoubleClick);
  return () => toolbar.removeEventListener("dblclick", onDoubleClick);
}

/** Page a maximized preview while focus stays in its panel. */
export function bindPreviewPaging(
  node: unknown,
  step: (direction: -1 | 1) => void,
  keys: "arrows" | "brackets" = "arrows",
): () => void {
  if (Platform.OS !== "web") return () => {};
  const pager = node as HTMLElement | null;
  if (!pager) return () => {};
  const panel = pager.closest<HTMLElement>('[data-testid="hover-preview"]');
  if (!panel) return () => {};
  const doc = pager.ownerDocument;
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const previousKey = keys === "arrows" ? "ArrowLeft" : "[";
    const nextKey = keys === "arrows" ? "ArrowRight" : "]";
    if (event.key !== previousKey && event.key !== nextKey) return;
    const target = event.target as HTMLElement;
    if (!panel.contains(target) || target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
    event.preventDefault();
    event.stopPropagation();
    step(event.key === previousKey ? -1 : 1);
  };
  if (keys === "brackets") {
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }
  // Preserve the legacy hover window's bubbling listener when details are off.
  doc.addEventListener("keydown", onKey);
  return () => doc.removeEventListener("keydown", onKey);
}

const FRAME_CONTROL = 'button, [role="button"], a, input, textarea, select, [contenteditable]:not([contenteditable="false"])';

function isFrameControl(target: EventTarget | null): boolean {
  // Called on the element: a DOM `closest` taken off it throws "Illegal invocation".
  return Boolean((target as Element | null)?.closest?.(FRAME_CONTROL));
}

function boxFrom(panel: HTMLElement): PreviewBox {
  const rect = panel.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/**
 * Drag the toolbar to move a preview, or an edge to resize it. A press that
 * does not travel stays a click: double-click on the toolbar can still
 * maximize, and a button still receives its tap. The window is only pinned
 * (`place`) once the pointer has actually moved.
 */
export function bindPreviewFrame(node: unknown, hooks: {
  toolbar(): unknown;
  readBox(): PreviewBox;
  writeBox(box: PreviewBox): void;
  hold(on: boolean): void;
  place(): void;
  leave(): void;
  bounds(): PreviewSize;
}): () => void {
  if (Platform.OS !== "web") return () => {};
  const panel = node as HTMLElement | null;
  if (!panel || typeof panel.addEventListener !== "function") return () => {};
  const doc = panel.ownerDocument;
  const view = doc?.defaultView;
  if (!doc || !view) return () => {};

  type Drag = {
    kind: "move" | PreviewEdge;
    pointerId: number;
    start: PreviewBox;
    x: number;
    y: number;
    moved: boolean;
  };
  let drag: Drag | null = null;
  const paint = (cursor: string) => {
    panel.style.cursor = cursor;
    const root = doc.documentElement;
    if (root?.style) root.style.cursor = cursor;
  };
  const edgeAt = (event: PointerEvent) => {
    const rect = panel.getBoundingClientRect();
    const hit = event.pointerType === "touch" ? PREVIEW_EDGE_HIT.touch : PREVIEW_EDGE_HIT.pointer;
    return previewEdgeAt(
      { x: event.clientX - rect.left, y: event.clientY - rect.top },
      { width: rect.width, height: rect.height },
      hit,
    );
  };
  const onToolbar = (target: EventTarget | null) => {
    const toolbar = hooks.toolbar() as { contains?(node: Node): boolean } | null;
    return Boolean(toolbar?.contains?.(target as Node));
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const delta = { x: event.clientX - drag.x, y: event.clientY - drag.y };
    if (!drag.moved) {
      if (Math.hypot(delta.x, delta.y) < PREVIEW_DRAG_SLOP) return;
      // Only a drag captures: a captured press sends its click and dblclick to the panel,
      // and the toolbar's double-click maximize would never see them.
      panel.setPointerCapture?.(drag.pointerId);
    }
    drag.moved = true;
    event.preventDefault();
    const next = drag.kind === "move"
      ? movePreview(drag.start, delta, hooks.bounds(), PREVIEW_LIMIT.margin)
      : resizePreview(drag.start, drag.kind, delta, hooks.bounds(), PREVIEW_MIN, PREVIEW_LIMIT.margin);
    hooks.writeBox(next);
    paint(drag.kind === "move" ? previewCursor("moving") : previewCursor(drag.kind));
  };
  const endDrag = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const moved = drag.moved;
    drag = null;
    doc.removeEventListener("pointermove", onPointerMove);
    doc.removeEventListener("pointerup", endDrag);
    doc.removeEventListener("pointercancel", endDrag);
    paint("");
    hooks.hold(false);
    if (moved) hooks.place();
    else if (typeof panel.matches === "function" && !panel.matches(":hover")) hooks.leave();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || drag) return;
    const edge = edgeAt(event);
    const draggingToolbar = onToolbar(event.target) && !isFrameControl(event.target);
    if (!edge && !draggingToolbar) return;
    if (edge) event.preventDefault();
    drag = {
      kind: edge ?? "move",
      pointerId: event.pointerId,
      start: hooks.readBox(),
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
    hooks.hold(true);
    doc.addEventListener("pointermove", onPointerMove);
    doc.addEventListener("pointerup", endDrag);
    doc.addEventListener("pointercancel", endDrag);
  };
  const onHover = (event: PointerEvent) => {
    if (drag) return;
    const edge = edgeAt(event);
    if (edge) paint(previewCursor(edge));
    else if (onToolbar(event.target) && !isFrameControl(event.target)) paint(previewCursor("move"));
    else paint("");
  };
  const onLeave = () => {
    if (!drag) paint("");
  };
  panel.addEventListener("pointerdown", onPointerDown);
  panel.addEventListener("pointermove", onHover);
  panel.addEventListener("pointerleave", onLeave);
  return () => {
    drag = null;
    paint("");
    panel.removeEventListener("pointerdown", onPointerDown);
    panel.removeEventListener("pointermove", onHover);
    panel.removeEventListener("pointerleave", onLeave);
    doc.removeEventListener("pointermove", onPointerMove);
    doc.removeEventListener("pointerup", endDrag);
    doc.removeEventListener("pointercancel", endDrag);
  };
}

/** A non-modal top-layer surface escapes transformed and clipped timeline rows. */
export function openPreviewLayer(node: unknown, anchor: unknown, close: () => void, options: {
  maximized?: boolean;
  /** Whether every line fits the body's width unwrapped, so wrapping changes nothing. */
  onLinesFit?(fits: boolean): void;
  /** The pointer is down on the frame, so leaving must not start the close timer. */
  onHold?(holding: boolean): void;
  /** The reader moved or resized the frame: pin it and stop following the row. */
  onPlace?(box: PreviewBox): void;
  /**
   * A box the reader already placed. The layer opens there, without the
   * entrance, instead of following the row or filling the viewport.
   */
  frame?: PreviewBox | null;
  /** A press ended without a drag and the pointer is no longer over the frame. */
  onLeave?(): void;
  /** Reapplies a placed frame after React commits, which rewrites the panel's style. */
  onFrame?(sync: () => void): void;
  /**
   * Opened as a window (a pop-out button): it keeps the box it opens in, as a
   * placed one does, and stays up while the reader goes on with the timeline
   * under it, which scrolls and takes presses as usual. Its close button or
   * Escape closes it.
   */
  floating?: boolean;
  /** Reopened for a row the host remounted: it was already on screen, so no entrance. */
  quiet?: boolean;
} = {}): () => void {
  if (Platform.OS !== "web") return () => {};
  const panel = node as HTMLElement;
  const row = anchor as HTMLElement;
  const content = row.closest<HTMLElement>(`[${PLUGIN_ROOT_ATTRIBUTE}]`);
  const viewport = row.closest<HTMLElement>('[data-testid="detail-chat"], [data-window-content]');
  const embedded = Boolean(viewport?.matches?.('[data-testid="detail-chat"]'));
  const view = panel.ownerDocument.defaultView!;
  panel.setAttribute("popover", "manual");
  panel.style.position = "fixed";
  panel.style.inset = "auto";
  panel.style.margin = "0";
  panel.style.padding = "0";
  panel.style.overflow = "hidden";
  panel.style.maxWidth = `${Math.max(0, view.innerWidth - 16)}px`;

  let below = true;
  // Set once the reader drags or resizes. Until then the panel follows its row.
  let frame: PreviewBox | null = options.frame ?? null;
  let holding = false;
  // Where a resting panel stays once the timeline scrolls under it on its
  // own: the host moves a finished call into its history and follows the
  // newest reply. The reader is still reading, so the panel neither closes
  // nor follows its row away from the pointer.
  let settled: number | null = null;
  // Where a panel above its row last opened, and whether the pointer is in it.
  let heldTop: number | null = null;
  let pointerInside = false;
  // When a key that scrolls the page last went down outside the panel. A
  // scroll right after it is the reader's; a wheel or a press outside closes
  // the panel on its own.
  let scrollKeyAt = Number.NEGATIVE_INFINITY;
  const screen = (): PreviewSize => ({ width: view.innerWidth, height: view.innerHeight });
  const floating = () => frame !== null || Boolean(options.maximized);
  const applyFrame = (box: PreviewBox) => {
    const next = clampPreview(box, screen(), PREVIEW_MIN, PREVIEW_LIMIT.margin);
    frame = next;
    // A column with a fixed height, so the body scrolls inside the box the reader set.
    panel.style.display = "flex";
    panel.style.flexDirection = "column";
    panel.style.left = `${next.x}px`;
    panel.style.top = `${next.y}px`;
    panel.style.width = `${next.width}px`;
    panel.style.height = `${next.height}px`;
    panel.style.maxWidth = "none";
    panel.style.maxHeight = `${next.height}px`;
    const fitted = panel.querySelector<HTMLElement>('[data-testid="hover-preview-body"]');
    if (fitted) fitted.style.flexGrow = "1";
  };
  const position = () => {
    if (holding) return;
    if (frame) {
      applyFrame(frame);
      return;
    }
    const contentRect = content?.getBoundingClientRect() ?? { left: 0, right: view.innerWidth };
    const left = Math.max(8, contentRect.left);
    const right = Math.min(view.innerWidth - 8, contentRect.right);
    panel.style.width = `${Math.max(0, right - left)}px`;
    panel.style.left = `${left}px`;
    if (options.maximized) {
      const viewportRect = viewport?.getBoundingClientRect() ?? { top: 0, bottom: view.innerHeight };
      const { margin, maximizedGap } = PREVIEW_LIMIT;
      const top = Math.max(margin, viewportRect.top) + maximizedGap;
      const bottom = Math.min(view.innerHeight - margin, viewportRect.bottom) - maximizedGap;
      const height = Math.max(0, bottom - top);
      // A column, so the body and a picture in it can take this height.
      // The popover UA style would otherwise leave the picture at its content size.
      panel.style.display = "flex";
      panel.style.flexDirection = "column";
      panel.style.height = `${height}px`;
      panel.style.maxHeight = `${height}px`;
      panel.style.top = `${top}px`;
      return;
    }
    panel.style.height = "";
    const boundsRect = embedded ? viewport?.getBoundingClientRect() : null;
    const topEdge = Math.max(PREVIEW_LIMIT.margin, boundsRect?.top ?? 0);
    const bottomEdge = Math.min(view.innerHeight - PREVIEW_LIMIT.margin, boundsRect?.bottom ?? view.innerHeight);
    if (settled !== null) {
      panel.style.maxHeight = `${Math.max(0, Math.min(PREVIEW_LIMIT.maxHeight, bottomEdge - settled))}px`;
      panel.style.top = `${settled}px`;
      return;
    }
    const rect = row.getBoundingClientRect();
    // A panel above its row hangs from the row, so a change in its height
    // (a translation, the raw toggle) would move its toolbar off the pointer
    // and the pointer out of the panel, which closes it. While the pointer is
    // in it, its top stays and its height runs down to the row at most.
    if (!below && pointerInside && heldTop !== null) {
      panel.style.maxHeight = `${Math.max(0, Math.min(PREVIEW_LIMIT.maxHeight, rect.top - 6 - heldTop))}px`;
      panel.style.top = `${heldTop}px`;
      return;
    }
    const room = bottomEdge - rect.bottom - 6;
    const above = rect.top - topEdge - 6;
    below = room >= Math.min(PREVIEW_LIMIT.maxHeight, panel.scrollHeight) || room >= above;
    panel.style.maxHeight = `${Math.max(0, Math.min(PREVIEW_LIMIT.maxHeight, below ? room : above))}px`;
    const top = below ? rect.bottom + 6 : Math.max(topEdge, rect.top - panel.getBoundingClientRect().height - 6);
    heldTop = below ? null : top;
    panel.style.top = `${top}px`;
  };
  panel.showPopover();
  // Reopened for a remounted row, the panel can come up under a resting pointer.
  pointerInside = typeof panel.matches === "function" && panel.matches(":hover");
  position();
  const body = panel.querySelector<HTMLElement>('[data-testid="hover-preview-body"]');
  const measure = () => {
    position();
    if (body && options.onLinesFit) options.onLinesFit(linesFit(body));
  };
  measure();
  if (options.floating && !frame && !options.maximized) frame = boxFrom(panel);
  // A box carried over from a drag is already in place, so it does not fade or grow again.
  if (!options.frame && !options.quiet) {
    if (options.maximized) grow(panel, hoverRects.get(panel));
    else reveal(panel, below);
  }
  hoverRects.delete(panel);
  // Content can grow while streaming or after syntax highlighting/fonts settle.
  const resizeObserver = new view.ResizeObserver(measure);
  resizeObserver.observe(panel);
  if (viewport) resizeObserver.observe(viewport);
  if (body) {
    resizeObserver.observe(body);
    for (const child of body.children) resizeObserver.observe(child);
  }
  const mutationObserver = new view.MutationObserver(() => {
    if (body) for (const child of body.children) resizeObserver.observe(child);
    measure();
  });
  if (body) mutationObserver.observe(body, { childList: true, subtree: true, characterData: true });
  if (options.maximized) panel.querySelector<HTMLElement>('[aria-label="Close preview"]')?.focus();
  options.onFrame?.(() => {
    if (!holding && frame) applyFrame(frame);
  });
  const unbindFrame = bindPreviewFrame(panel, {
    toolbar: () => panel.querySelector('[data-testid="hover-preview-toolbar"]'),
    readBox: () => frame ?? boxFrom(panel),
    writeBox: applyFrame,
    hold(on) {
      holding = on;
      options.onHold?.(on);
    },
    place() {
      if (frame) applyFrame(frame);
      if (body && options.onLinesFit) options.onLinesFit(linesFit(body));
      if (frame) options.onPlace?.(frame);
    },
    leave() { options.onLeave?.(); },
    bounds: screen,
  });
  const onScroll = (event: Event) => {
    // Scrolling the preview must not dismiss it or scroll the timeline.
    // A frame the reader has placed stays, the way a maximized one does.
    if (floating() || panel.contains(event.target as Node)) return;
    if (Date.now() - scrollKeyAt < SCROLL_KEY_MS) {
      close();
      return;
    }
    settled ??= Number.parseFloat(panel.style.top) || 0;
  };
  // While the panel is up the wheel never moves what lies under it. Inside the
  // panel it scrolls the panel's own scrollers and stops at their ends instead
  // of chaining out to the timeline; outside, a resting panel closes.
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey) return; // pinch zoom
    const target = event.target as Node;
    if (onSelectionBar(target)) return;
    if (panel.contains(target)) {
      if (!scrollsWithin(target, panel, event.deltaX, event.deltaY)) event.preventDefault();
      return;
    }
    if (options.floating) return;
    event.preventDefault();
    if (!floating()) close();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (options.floating) return;
    if (!panel.contains(event.target as Node) && !onSelectionBar(event.target)) close();
  };
  // Caught on the way down: the reply box, which holds focus while the reader
  // watches a stream, stops Escape before it bubbles to the document. One
  // Escape closes the panel and goes no further.
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.isComposing) {
      // The details shell owns Escape while open; its capture handler closes
      // that pane and stops the legacy hover popover from closing as well.
      if (hasActiveDetailsKeyboard(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (SCROLL_KEYS.has(event.key) && !panel.contains(event.target as Node) && !editable(event.target)) scrollKeyAt = Date.now();
  };
  const onPanelEnter = () => { pointerInside = true; };
  const onPanelLeave = () => {
    pointerInside = false;
    measure();
  };
  const onResize = () => { if (floating()) measure(); else close(); };
  const onBlur = () => { if (!floating()) close(); };
  view.addEventListener("scroll", onScroll, true);
  view.addEventListener("wheel", onWheel, { capture: true, passive: false });
  view.addEventListener("resize", onResize);
  view.addEventListener("blur", onBlur);
  panel.ownerDocument.addEventListener("pointerdown", onPointerDown, true);
  panel.ownerDocument.addEventListener("keydown", onKey, true);
  panel.addEventListener("mouseenter", onPanelEnter);
  panel.addEventListener("mouseleave", onPanelLeave);
  return () => {
    panel.removeEventListener("mouseenter", onPanelEnter);
    panel.removeEventListener("mouseleave", onPanelLeave);
    view.removeEventListener("scroll", onScroll, true);
    view.removeEventListener("wheel", onWheel, true);
    view.removeEventListener("resize", onResize);
    view.removeEventListener("blur", onBlur);
    panel.ownerDocument.removeEventListener("pointerdown", onPointerDown, true);
    panel.ownerDocument.removeEventListener("keydown", onKey, true);
    resizeObserver.disconnect();
    mutationObserver.disconnect();
    unbindFrame();
    // Maximize re-lays out this same panel: the grow starts from where it was.
    if (!options.maximized) hoverRects.set(panel, panel.getBoundingClientRect());
    panel.hidePopover();
  };
}

/** Keys that scroll the page when focus is not in a field. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
/** How long after such a key a scroll still counts as the reader's: key repeat and a smooth scroll both land inside it. */
const SCROLL_KEY_MS = 1000;

function editable(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.closest !== "function") return false;
  return element.isContentEditable || element.closest("input, textarea, select, [contenteditable='true']") !== null;
}

/**
 * Fades the panel in while it slides `DESKTOP_OVERLAY.shift` px away from its
 * row. A translate leaves the panel's measured height alone, which placing it
 * above the row reads. No fill: once played, the panel's own style stands.
 */
function reveal(panel: HTMLElement, below: boolean): void {
  const view = panel.ownerDocument.defaultView!;
  if (typeof panel.animate !== "function" || view.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const from = below ? -DESKTOP_OVERLAY.shift : DESKTOP_OVERLAY.shift;
  panel.animate(
    [{ opacity: DESKTOP_OVERLAY.opacity, transform: `translateY(${from}px)` }, { opacity: 1, transform: "none" }],
    { duration: DESKTOP_OVERLAY.ms, easing: DESKTOP_OVERLAY.cssEase },
  );
}

/** Where each hover panel last stood, until the layer that replaces it reads it. */
const hoverRects = new WeakMap<HTMLElement, DOMRect>();

/** Maximize: the panel's clip opens from its hover box to the whole panel. */
export const PREVIEW_GROW = { ms: DESKTOP_OVERLAY.ms, shadow: 48 } as const;

/**
 * Lays the panel out at its maximized size at once, then opens a clip from the
 * box it had while hovering. Nothing is scaled, so text never stretches, and
 * layout runs once. The end of the clip reaches past the panel so its shadow
 * comes in with it; with no fill, the clip is gone once played.
 */
function grow(panel: HTMLElement, from: DOMRect | undefined): void {
  const view = panel.ownerDocument.defaultView!;
  if (!from || typeof panel.animate !== "function" || view.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const to = panel.getBoundingClientRect();
  const inset = [from.top - to.top, to.right - from.right, to.bottom - from.bottom, from.left - to.left]
    .map((side) => `${Math.max(0, side)}px`).join(" ");
  const round = `round ${radiusV2.overlay}px`;
  panel.animate(
    [{ clipPath: `inset(${inset} ${round})` }, { clipPath: `inset(-${PREVIEW_GROW.shadow}px ${round})` }],
    { duration: PREVIEW_GROW.ms, easing: DESKTOP_OVERLAY.cssEase },
  );
}

/**
 * True when a scroller between `target` and `root` (exclusive) can still move
 * by this wheel delta, so the browser should take the event.
 */
export function scrollsWithin(target: Node, root: HTMLElement, deltaX: number, deltaY: number): boolean {
  const view = root.ownerDocument.defaultView!;
  for (let node: Node | null = target; node && node !== root; node = node.parentNode) {
    if (node.nodeType !== 1) continue;
    const element = node as HTMLElement;
    const style = view.getComputedStyle(element);
    if (deltaY !== 0 && /auto|scroll|overlay/.test(style.overflowY)) {
      const room = deltaY < 0 ? element.scrollTop : element.scrollHeight - element.clientHeight - element.scrollTop;
      if (room > 1) return true;
    }
    if (deltaX !== 0 && /auto|scroll|overlay/.test(style.overflowX)) {
      const room = deltaX < 0 ? element.scrollLeft : element.scrollWidth - element.clientWidth - element.scrollLeft;
      if (room > 1) return true;
    }
  }
  return false;
}

/**
 * True when the body's content, laid out without wrapping, is no wider than
 * the body: its width is set to `max-content` for one synchronous layout and
 * put back before anything paints. A sideways-scrolling body measures the
 * same way, since a scroller's max-content width is its content's.
 */
export function linesFit(body: HTMLElement): boolean {
  const { width, maxWidth } = body.style;
  const fitted = body.getBoundingClientRect().width;
  // The wider layout is shorter, and a code block in it as wide as its lines,
  // so the browser clamps their offsets; nothing gives them back. This runs on
  // every change to the content: a streaming body went back to its top each
  // time, under the reader's scroll and the tail that follows the newest output.
  const scrolled = [body, ...Array.from(body.querySelectorAll<HTMLElement>("*"))]
    .filter((element) => element.scrollTop !== 0 || element.scrollLeft !== 0)
    .map((element) => ({ element, top: element.scrollTop, left: element.scrollLeft }));
  body.style.width = "max-content";
  body.style.maxWidth = "none";
  const natural = body.getBoundingClientRect().width;
  body.style.width = width;
  body.style.maxWidth = maxWidth;
  for (const { element, top, left } of scrolled) {
    if (element.scrollTop !== top) element.scrollTop = top;
    if (element.scrollLeft !== left) element.scrollLeft = left;
  }
  return natural <= fitted + 0.5;
}

/**
 * Closes a control a long press opened once the reader scrolls anything (the
 * chat list, the table's own scroller) or touches outside it. Interactive
 * details can opt to keep their own scrolling region open. Bound only while
 * it is open. Web only.
 *
 * With `keepOnScroll` scrolling never closes it (a selection that rides the
 * page): only a press elsewhere does. A mouse press on a scrollbar is a scroll,
 * and a touch counts once it lifts as a tap, since a touch that moves, lingers
 * or is taken by the browser is a scroll or a hold.
 */
export function bindTouchDismiss(node: unknown, close: () => void, options: {
  allowInsideScroll?: boolean;
  /** A press outside that should not close it. */
  keep?: (event: PointerEvent) => boolean;
  keepOnScroll?: boolean;
} = {}): () => void {
  if (Platform.OS !== "web") return () => {};
  const element = node as HTMLElement | null;
  if (!element) return () => {};
  const doc = element.ownerDocument;
  const view = doc.defaultView!;
  const outside = (event: PointerEvent) => !element.contains(event.target as Node) && !options.keep?.(event);
  if (options.keepOnScroll) {
    let touch: { id: number; x: number; y: number; time: number } | null = null;
    const down = (event: PointerEvent) => {
      touch = null;
      if (!outside(event)) return;
      if (event.pointerType !== "mouse") touch = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
      else if (!onScrollbar(event)) close();
    };
    const up = (event: PointerEvent) => {
      const start = touch;
      touch = null;
      if (start && start.id === event.pointerId && event.timeStamp - start.time < TAP_MAX_MS
        && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= TAP_SLOP) close();
    };
    const cancel = () => { touch = null; };
    doc.addEventListener("pointerdown", down, true);
    doc.addEventListener("pointerup", up, true);
    doc.addEventListener("pointercancel", cancel, true);
    return () => {
      doc.removeEventListener("pointerdown", down, true);
      doc.removeEventListener("pointerup", up, true);
      doc.removeEventListener("pointercancel", cancel, true);
    };
  }
  const press = (event: PointerEvent) => { if (outside(event)) close(); };
  const scroll = (event: Event) => {
    if (options.allowInsideScroll && element.contains(event.target as Node)) return;
    close();
  };
  view.addEventListener("scroll", scroll, true);
  doc.addEventListener("pointerdown", press, true);
  return () => {
    view.removeEventListener("scroll", scroll, true);
    doc.removeEventListener("pointerdown", press, true);
  };
}

/** A touch that lifts within this long and this near where it began is a tap; a hold starts at 350 ms. */
const TAP_MAX_MS = 300;
const TAP_SLOP = 8;

/**
 * A press on the pressed element's own scrollbar: past its content box, where
 * a classic scrollbar sits. An overlay scrollbar takes no room and reads as
 * content.
 */
function onScrollbar(event: PointerEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (!target || typeof target.clientWidth !== "number" || typeof event.offsetX !== "number") return false;
  return (target.scrollHeight > target.clientHeight && target.clientWidth > 0 && event.offsetX >= target.clientWidth)
    || (target.scrollWidth > target.clientWidth && target.clientHeight > 0 && event.offsetY >= target.clientHeight);
}

/** Keeps a long press on the element from raising iOS Safari's callout. Web only. */
export function suppressTouchCallout(node: unknown): void {
  if (Platform.OS !== "web") return;
  (node as HTMLElement | null)?.style.setProperty("-webkit-touch-callout", "none");
}

/** Handle Escape before the host composer consumes it. */
export function bindDetailsEscape(node: unknown, close: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = (node as HTMLElement | null)?.ownerDocument;
  if (!doc) return () => {};
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  doc.addEventListener("keydown", keydown, true);
  return () => doc.removeEventListener("keydown", keydown, true);
}

/** Active agent route parsed from `window.location.pathname` on web/desktop. */
export function currentRouteAgent(): { serverId: string; agentId: string } | null {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  const match = /^\/h\/([^/]+)\/agent\/([^/]+)/.exec(window.location.pathname);
  if (!match) return null;
  try {
    const serverId = decodeURIComponent(match[1]!);
    const agentId = decodeURIComponent(match[2]!);
    return serverId && agentId ? { serverId, agentId } : null;
  } catch {
    return null;
  }
}

let fallbackToastTimer: ReturnType<typeof setTimeout> | null = null;

/** Lightweight DOM toast fallback when an action runs with no mounted ToastProvider. Web only. */
export function showWebFallbackToast(message: string, durationMs = 2800): void {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) return;
  let el = document.querySelector<HTMLElement>('[data-better-paseo-toast="1"]');
  if (!el) {
    el = document.createElement("div");
    el.setAttribute("data-better-paseo-toast", "1");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.style.position = "fixed";
    el.style.left = "50%";
    el.style.bottom = "28px";
    el.style.transform = "translateX(-50%)";
    el.style.zIndex = "99999";
    el.style.pointerEvents = "none";
    el.style.padding = "8px 16px";
    el.style.borderRadius = "9999px";
    el.style.backgroundColor = "rgba(24, 24, 27, 0.92)";
    el.style.color = "#f4f4f5";
    el.style.fontSize = "13px";
    el.style.lineHeight = "18px";
    el.style.fontWeight = "500";
    el.style.boxShadow = "0 4px 16px rgba(0, 0, 0, 0.28)";
    document.body.appendChild(el);
  }
  el.textContent = message;
  if (fallbackToastTimer !== null) clearTimeout(fallbackToastTimer);
  fallbackToastTimer = setTimeout(() => {
    fallbackToastTimer = null;
    el?.remove();
  }, durationMs);
}

export interface LastUserPromptTarget {
  /** Candidate `data-message-id` values (`clientMessageId`, `messageId`) in priority order. */
  messageIds: string[];
  /** Canonical timeline seq (matches `[data-testid="chat-outline-tick-${seq}"]` if present). */
  seq: number | null;
  /** Normalized whitespace snippet of the prompt text (fallback matcher). */
  textSnippet: string;
}

export interface ChatDomSnapshot {
  pathname: string;
  visibleChats: Set<Element>;
  lastUserMessages: Set<Element>;
}

const CHAT_SCROLL_SELECTOR = '[data-testid="agent-chat-scroll"]';
const USER_MESSAGE_SELECTOR = '[data-testid="user-message"]';
const HISTORY_ROW_SELECTOR = "[data-history-row-id]";
const PROMPT_TOP_INSET_PX = 8;
const PROMPT_TOLERANCE_PX = 2;
const PROMPT_MAX_WAIT_MS = 4_000;
const PROMPT_TARGET_WAIT_MS = 1_000;
const PROMPT_SETTLE_STABLE_MS = 420;
const PROMPT_MAX_SETTLE_MS = 1_800;
const PROMPT_VIRTUAL_NUDGE_AFTER_MS = 350;
const PROMPT_VIRTUAL_NUDGE_INTERVAL_MS = 120;
const PROMPT_MAX_VIRTUAL_NUDGES = 15;
const PROMPT_USER_CANCEL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Collapse runs of whitespace so DOM text comparisons survive line wrapping. */
export function normalizePromptSnippet(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function isElementRendered(element: Element): boolean {
  return typeof element.getClientRects === "function" && element.getClientRects().length > 0;
}

function visibleChatElements(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(CHAT_SCROLL_SELECTOR)).filter(
    (el) => isElementRendered(el) && el.clientHeight > 0,
  );
}

function lastVisibleUserMessage(chat: Element): HTMLElement | null {
  const nodes = chat.querySelectorAll<HTMLElement>(USER_MESSAGE_SELECTOR);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (isElementRendered(node)) return node;
  }
  return null;
}

function promptScrollHolder(): { cancel: (() => void) | null } {
  const holder = globalThis as typeof globalThis & {
    __betterPaseoPromptScrollV1?: { cancel: (() => void) | null };
  };
  return (holder.__betterPaseoPromptScrollV1 ??= { cancel: null });
}

/** Cancel any active cross-host prompt-scroll job before starting a new one. */
export function cancelPendingPromptScroll(): void {
  const holder = promptScrollHolder();
  const active = holder.cancel;
  holder.cancel = null;
  active?.();
}

/** Snapshot visible chat containers and their last prompts right before navigating. */
export function captureChatDomSnapshot(): ChatDomSnapshot | null {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof window === "undefined") {
    return null;
  }
  const chats = visibleChatElements();
  const visibleChats = new Set<Element>(chats);
  const lastUserMessages = new Set<Element>();
  for (const chat of chats) {
    const last = lastVisibleUserMessage(chat);
    if (last) lastUserMessages.add(last);
  }
  return {
    pathname: window.location.pathname,
    visibleChats,
    lastUserMessages,
  };
}

function matchesSnippet(elementText: string, snippet: string): boolean {
  if (!snippet) return false;
  const normalized = normalizePromptSnippet(elementText);
  if (!normalized) return false;
  if (normalized === snippet || normalized.startsWith(snippet)) return true;
  return snippet.length >= 4 && normalized.includes(snippet);
}

function pickActiveChatForRecovery(
  chats: readonly HTMLElement[],
  beforeSnapshot: ChatDomSnapshot | null,
  elapsedMs: number,
): HTMLElement | null {
  if (chats.length === 0) return null;
  if (beforeSnapshot) {
    const fresh = chats.find((chat) => !beforeSnapshot.visibleChats.has(chat));
    if (fresh) return fresh;
  }
  const activeEl = document.activeElement;
  if (activeEl) {
    const focused = chats.find((chat) => chat.contains(activeEl));
    if (focused) return focused;
  }
  if (chats.length === 1) {
    const routeChanged = !beforeSnapshot || window.location.pathname !== beforeSnapshot.pathname;
    if (routeChanged || elapsedMs >= PROMPT_VIRTUAL_NUDGE_AFTER_MS) return chats[0]!;
  }
  return null;
}

function findTargetInVisibleChats(
  chats: readonly HTMLElement[],
  target: LastUserPromptTarget | null,
  beforeSnapshot: ChatDomSnapshot | null,
  allowDomFallback: boolean,
): { chat: HTMLElement; targetEl: HTMLElement } | null {
  if (target?.messageIds.length) {
    for (const id of target.messageIds) {
      const selector = `[data-message-id="${escapeAttrValue(id)}"]`;
      for (const chat of chats) {
        const el = chat.querySelector<HTMLElement>(selector);
        if (el && isElementRendered(el)) return { chat, targetEl: el };
      }
    }
  }

  if (target?.textSnippet) {
    for (const chat of chats) {
      const userNodes = chat.querySelectorAll<HTMLElement>(USER_MESSAGE_SELECTOR);
      for (let i = userNodes.length - 1; i >= 0; i--) {
        const node = userNodes[i]!;
        if (isElementRendered(node) && matchesSnippet(node.textContent ?? "", target.textSnippet)) {
          return { chat, targetEl: node };
        }
      }
      const rows = chat.querySelectorAll<HTMLElement>(HISTORY_ROW_SELECTOR);
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i]!;
        if (isElementRendered(row) && matchesSnippet(row.textContent ?? "", target.textSnippet)) {
          return { chat, targetEl: row };
        }
      }
    }
  }

  if (!allowDomFallback) return null;

  const switched =
    !beforeSnapshot ||
    window.location.pathname !== beforeSnapshot.pathname ||
    chats.some((chat) => {
      if (!beforeSnapshot.visibleChats.has(chat)) return true;
      const last = lastVisibleUserMessage(chat);
      return last !== null && !beforeSnapshot.lastUserMessages.has(last);
    });
  if (!switched) return null;

  let candidateChat: HTMLElement | null = null;
  if (beforeSnapshot) {
    candidateChat = chats.find((chat) => !beforeSnapshot.visibleChats.has(chat)) ?? null;
  }
  if (!candidateChat) {
    const activeEl = document.activeElement;
    if (activeEl) {
      candidateChat = chats.find((chat) => chat.contains(activeEl)) ?? null;
    }
  }
  if (!candidateChat && chats.length === 1) candidateChat = chats[0]!;
  if (!candidateChat) {
    candidateChat = chats.find((chat) => {
      const last = lastVisibleUserMessage(chat);
      return last !== null && (!beforeSnapshot || !beforeSnapshot.lastUserMessages.has(last));
    }) ?? null;
  }
  if (!candidateChat) return null;
  const targetEl = lastVisibleUserMessage(candidateChat);
  return targetEl ? { chat: candidateChat, targetEl } : null;
}

function findOutlineTick(chat: HTMLElement, seq: number): HTMLElement | null {
  const selector = `[data-testid="chat-outline-tick-${escapeAttrValue(String(seq))}"]`;
  let node: HTMLElement | null = chat;
  for (let depth = 0; node && depth <= 4; depth++, node = node.parentElement) {
    const tick = node.querySelector<HTMLElement>(selector);
    if (tick) return tick;
  }
  return null;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * Scroll the newly opened chat pane so the last user prompt sits at the top edge
 * (`8px` inset, matching Paseo's prompt-jump inset). Dispatches a synthetic upward
 * `wheel` event before reducing `scrollTop` so Paseo 0.22 disengages stick-to-bottom.
 */
export function scheduleScrollToLastUserPrompt(
  targetPromise: Promise<LastUserPromptTarget | null>,
  beforeSnapshot: ChatDomSnapshot | null,
): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }
  cancelPendingPromptScroll();

  let cancelled = false;
  let dispatchingSyntheticWheel = false;
  let resolvedTarget: LastUserPromptTarget | null | undefined = undefined;
  let rafId: number | null = null;
  let firstAlignedAt: number | null = null;
  let stableSince: number | null = null;
  let lastScrollHeight = -1;
  let outlineClicked = false;
  let nudges = 0;
  let lastNudgeAt = 0;
  const startedAt = nowMs();

  const onWheel = () => {
    if (!dispatchingSyntheticWheel) cancel();
  };
  const onPointerDown = () => cancel();
  const onTouchStart = () => cancel();
  const onKeyDown = (event: KeyboardEvent) => {
    if (PROMPT_USER_CANCEL_KEYS.has(event.key)) cancel();
  };

  function cancel(): void {
    if (cancelled) return;
    cancelled = true;
    if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
    }
    rafId = null;
    window.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("touchstart", onTouchStart, true);
    window.removeEventListener("keydown", onKeyDown, true);
    const holder = promptScrollHolder();
    if (holder.cancel === cancel) holder.cancel = null;
  }

  function scrollChatUpTo(chat: HTMLElement, nextScrollTop: number): void {
    if (nextScrollTop < chat.scrollTop - 1) {
      dispatchingSyntheticWheel = true;
      try {
        const wheelEvent =
          typeof WheelEvent === "function"
            ? new WheelEvent("wheel", { deltaY: -12, bubbles: true, cancelable: true })
            : new Event("wheel", { bubbles: true, cancelable: true });
        chat.dispatchEvent(wheelEvent);
      } finally {
        dispatchingSyntheticWheel = false;
      }
    }
    chat.scrollTop = nextScrollTop;
  }

  function scheduleNext(): void {
    if (cancelled) return;
    if (typeof window.requestAnimationFrame === "function") {
      rafId = window.requestAnimationFrame(step);
    }
  }

  function step(): void {
    rafId = null;
    if (cancelled) return;
    const now = nowMs();
    const elapsed = now - startedAt;
    if (firstAlignedAt === null && elapsed > PROMPT_MAX_WAIT_MS) {
      cancel();
      return;
    }
    if (firstAlignedAt !== null && now - firstAlignedAt > PROMPT_MAX_SETTLE_MS) {
      cancel();
      return;
    }

    const chats = visibleChatElements();
    const allowFallback = resolvedTarget === null || elapsed >= PROMPT_TARGET_WAIT_MS;
    const target = resolvedTarget === undefined ? null : resolvedTarget;
    const hit = findTargetInVisibleChats(chats, target, beforeSnapshot, allowFallback);

    if (hit) {
      const chatRect = hit.chat.getBoundingClientRect();
      const targetRect = hit.targetEl.getBoundingClientRect();
      const maxScrollTop = Math.max(0, hit.chat.scrollHeight - hit.chat.clientHeight);
      const delta = targetRect.top - chatRect.top - PROMPT_TOP_INSET_PX;
      const desired = Math.min(maxScrollTop, Math.max(0, hit.chat.scrollTop + delta));
      const atBottomClamp = delta > PROMPT_TOLERANCE_PX && hit.chat.scrollTop >= maxScrollTop - PROMPT_TOLERANCE_PX;
      const aligned =
        Math.abs(delta) <= PROMPT_TOLERANCE_PX ||
        atBottomClamp ||
        Math.abs(desired - hit.chat.scrollTop) <= 1;

      if (!aligned) {
        if (firstAlignedAt === null) firstAlignedAt = now;
        stableSince = null;
        lastScrollHeight = hit.chat.scrollHeight;
        scrollChatUpTo(hit.chat, desired);
      } else {
        if (firstAlignedAt === null) firstAlignedAt = now;
        if (hit.chat.scrollHeight !== lastScrollHeight) {
          lastScrollHeight = hit.chat.scrollHeight;
          stableSince = now;
        } else if (stableSince === null) {
          stableSince = now;
        } else if (now - stableSince >= PROMPT_SETTLE_STABLE_MS) {
          cancel();
          return;
        }
      }
    } else if (resolvedTarget && !outlineClicked && resolvedTarget.seq !== null && chats.length > 0) {
      const activeChat = pickActiveChatForRecovery(chats, beforeSnapshot, elapsed);
      if (activeChat) {
        const tick = findOutlineTick(activeChat, resolvedTarget.seq);
        if (tick) {
          outlineClicked = true;
          tick.click();
        }
      }
    } else if (
      resolvedTarget &&
      elapsed >= PROMPT_VIRTUAL_NUDGE_AFTER_MS &&
      nudges < PROMPT_MAX_VIRTUAL_NUDGES &&
      now - lastNudgeAt >= PROMPT_VIRTUAL_NUDGE_INTERVAL_MS
    ) {
      const activeChat = pickActiveChatForRecovery(chats, beforeSnapshot, elapsed);
      if (
        activeChat &&
        activeChat.scrollTop > 0 &&
        activeChat.querySelector(`${HISTORY_ROW_SELECTOR}, ${USER_MESSAGE_SELECTOR}`)
      ) {
        nudges += 1;
        lastNudgeAt = now;
        const stepPx = Math.max(200, Math.floor(activeChat.clientHeight * 0.8));
        scrollChatUpTo(activeChat, Math.max(0, activeChat.scrollTop - stepPx));
      }
    }

    scheduleNext();
  }

  promptScrollHolder().cancel = cancel;
  window.addEventListener("wheel", onWheel, { capture: true, passive: true });
  window.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  window.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  window.addEventListener("keydown", onKeyDown, { capture: true, passive: true });

  void targetPromise.then(
    (value) => {
      resolvedTarget = value;
    },
    () => {
      resolvedTarget = null;
    },
  );

  scheduleNext();
  return cancel;
}
