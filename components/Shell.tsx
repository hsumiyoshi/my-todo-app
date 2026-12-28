import AlertBand from "./AlertBand";
import AliasLoader from "./AliasLoader";
import CaptureFab from "./CaptureFab";
import ChatDock from "./ChatDock";
import CommandPalette from "./CommandPalette";
import DraftReasonHost from "./DraftReason";
import KeyNav from "./KeyNav";
import MapWindowHost from "./MapWindow";
import MilesWindowHost from "./MilesWindow";
import MobileNav from "./MobileNav";
import MobileQuickAdd from "./MobileQuickAdd";
import OfflineBanner from "./OfflineBanner";
import PushResync from "./PushResync";
import QuickAddDialog from "./QuickAddDialog";
import RefPeekHost from "./RefPeekHost";
import Sidebar from "./Sidebar";
import { TodayBanner } from "./TodayMark";
import TaskModalHost from "./TaskModalHost";
import ToastHost from "./ToastHost";
import ViewportHeal from "./ViewportHeal";
import { TodayRail, TodayStrip } from "./TodayRail";

export default function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <AliasLoader />
      <ViewportHeal />
      <KeyNav />
      <CommandPalette />
      <Sidebar />
      <main className="content">
        <div className="content-inner">
          {/* 急ぎの知らせ(#877)。どの画面でも一番上に出し、「見た」を押すまで消さない */}
          <AlertBand />
          <OfflineBanner />
          {/* ホーム以外で開いた時も、今日やるを1行で出す(#1477。前は今日の3つの1行。#730・#359) */}
          <TodayBanner />
          {/* 今日のタイムライン(#732)。狭い画面とスマホは本文の上の1行、広い画面は右の列 */}
          <TodayStrip />
          {children}
        </div>
      </main>
      {/* 受付のチャット(#1170)。どの画面からも開く。PC はサイドバー、スマホは右下のボタンから。
          PC は本文と今日の予定の間の列に置く(#1178)ので、ここに並べる */}
      <ChatDock />
      <TodayRail />
      <MobileNav />
      <CaptureFab />
      <MobileQuickAdd />
      <QuickAddDialog />
      <ToastHost />
      {/* 秘書の案と違う返事に、一言の訳を添える欄(#1439)。どの画面で返事をしても、画面の上に出す */}
      <DraftReasonHost />
      {/* 頭の地図の窓。タスクの窓は、この上に重なる */}
      <MapWindowHost />
      <MilesWindowHost />
      <TaskModalHost />
      {/* 文の中の番号を押した時の、小さな窓(#1753)。タスクの窓の上に出す */}
      <RefPeekHost />
      {/* この端末の通知の届け先を、サーバーへ送り直す(#1122。画面には出さない) */}
      <PushResync />
    </div>
  );
}
