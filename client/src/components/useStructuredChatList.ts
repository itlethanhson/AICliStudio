import { useLayoutEffect, useMemo, useRef, useState } from 'react';

const OVERSCAN = 600;
const ESTIMATED_ROW_HEIGHT = 110;
const GAP = 12;

function rowAt(offsets: number[], position: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2);
    if (offsets[middle] <= position) low = middle;
    else high = middle - 1;
  }
  return Math.min(low, offsets.length - 2);
}

export function useStructuredChatList<T extends { id: number }>(
  cards: T[], visible: boolean, autoScroll: boolean, isStreaming: boolean, fontSize: number
) {
  const listRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const sizes = useRef(new Map<number, number>());
  const savedTop = useRef(0);
  const atBottom = useRef(true);
  const previous = useRef<{ cards: T[]; offsets: number[] } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [measurement, setMeasurement] = useState(0);
  const [focusedId, setFocusedId] = useState<number | null>(null);

  const offsets = useMemo(() => {
    const result = [0];
    for (const card of cards) {
      result.push(result[result.length - 1] + (sizes.current.get(card.id) ?? ESTIMATED_ROW_HEIGHT) + GAP);
    }
    return result;
  }, [cards, measurement, fontSize]);
  const totalHeight = Math.max(0, offsets[offsets.length - 1] - GAP);
  const following = autoScroll && atBottom.current;
  const position = following ? Math.max(0, totalHeight - viewportHeight) : Math.min(scrollTop, totalHeight);
  const start = Math.max(0, rowAt(offsets, position - OVERSCAN));
  const end = rowAt(offsets, position + viewportHeight + OVERSCAN) + 1;
  const indices = Array.from({ length: end - start }, (_, index) => start + index);
  if (focusedId !== null) {
    const index = cards.findIndex(card => card.id === focusedId);
    if (index >= 0 && (index < start || index >= end)) {
      if (index < start) indices.unshift(index);
      else indices.push(index);
    }
  }

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !visible) return;
    const old = previous.current;
    let top = savedTop.current;

    // Keep the same card and offset if measurements change above the reader.
    if (!following && old && old.offsets !== offsets) {
      const oldIndex = rowAt(old.offsets, top);
      const anchor = old.cards[oldIndex];
      if (anchor) {
        const index = cards.findIndex(card => card.id === anchor.id);
        if (index >= 0) top = offsets[index] + top - old.offsets[oldIndex];
      }
    }

    list.scrollTop = following ? list.scrollHeight : top;
    savedTop.current = list.scrollTop;
    setScrollTop(list.scrollTop);
    setViewportHeight(list.clientHeight);
    previous.current = { cards, offsets };
  }, [cards, offsets, visible, following, isStreaming, viewportHeight]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const rows = rowsRef.current;
    if (!visible || !list || !rows) return;
    const observer = new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        if (entry.target === list) {
          setViewportHeight(list.clientHeight);
          continue;
        }
        const row = entry.target as HTMLElement;
        const height = row.offsetHeight;
        const id = Number(row.dataset.cardId);
        if (height > 0 && sizes.current.get(id) !== height) {
          sizes.current.set(id, height);
          changed = true;
        }
      }
      if (changed) setMeasurement(version => version + 1);
    });
    observer.observe(list);
    for (const row of rows.children) observer.observe(row);
    const children = new MutationObserver(records => {
      for (const record of records) {
        for (const row of record.removedNodes) if (row instanceof HTMLElement) observer.unobserve(row);
        for (const row of record.addedNodes) if (row instanceof HTMLElement) observer.observe(row);
      }
    });
    children.observe(rows, { childList: true });
    return () => {
      observer.disconnect();
      children.disconnect();
    };
  }, [visible]);

  useLayoutEffect(() => {
    if (sizes.current.size <= cards.length + 1000) return;
    // The parser caps history. Drop measurements for old entries on long-running tabs.
    sizes.current.clear();
    setMeasurement(version => version + 1);
  }, [cards.length, measurement]);

  function onScroll() {
    const list = listRef.current;
    if (!visible || !list) return;
    savedTop.current = list.scrollTop;
    atBottom.current = list.scrollHeight - list.clientHeight - list.scrollTop <= 24;
    setScrollTop(list.scrollTop);
  }

  return {
    listRef, rowsRef, totalHeight, indices, offsets, onScroll, setFocusedId,
    followEnd: () => { atBottom.current = true; },
  };
}
