/**
 * ベル(質問・リマインダー・更新履歴)を「要対応」1つにまとめて埋め込む時の共通プロパティ。
 * embedded のときはボタンを描かず、親(AttentionBell)が開閉と外側クリックを受け持つ
 */
export interface EmbedProps {
  embedded?: boolean;
  /** 親のパネルで、このタブが表示中か */
  visible?: boolean;
  /** 項目を開いた時など、親のパネルを閉じてほしい */
  onClose?: () => void;
  /** 通知・行のリンクなどから、このタブで開いてほしい */
  onRequestOpen?: () => void;
  /** バッジ用の件数を親へ知らせる */
  onCount?: (n: number) => void;
}
