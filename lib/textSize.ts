/** 文字の大きさの設定(標準/大)。端末ごとに覚える(iPhone と PC で別にしたい) */
export const TEXT_SIZE_KEY = "todo:text-size";

/**
 * 読み込み前に html へ付ける(大のまま開いた時に、標準の大きさで一瞬出ないように)。app/layout.tsx が使う。
 * サーバーの部品からも読むので、"use client" の部品とは別のファイルに置く
 */
export const TEXT_SIZE_BOOT = `try{if(localStorage.getItem("${TEXT_SIZE_KEY}")==="large")document.documentElement.dataset.textSize="large"}catch(e){}`;
