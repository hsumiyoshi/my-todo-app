"use client";

import { useCallback, useEffect, useRef } from "react";
import { isTopLayer, popLayer, pushLayer } from "./taskActions";

/**
 * 開いている間、画面の上の層として積む。返す関数は「自分が一番上か」。
 * キーと Escape は一番上の層だけで受ける(重なった2枚が同時に閉じ、裏の画面もキーを受けていた)
 */
export function useLayer(active: boolean): () => boolean {
  const idRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const id = pushLayer();
    idRef.current = id;
    return () => {
      popLayer(id);
      if (idRef.current === id) idRef.current = null;
    };
  }, [active]);
  return useCallback(() => idRef.current !== null && isTopLayer(idRef.current), []);
}
