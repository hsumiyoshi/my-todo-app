import AliasLoader from "./AliasLoader";
import CaptureFab from "./CaptureFab";
import CommandPalette from "./CommandPalette";
import KeyNav from "./KeyNav";
import MobileNav from "./MobileNav";
import MobileQuickAdd from "./MobileQuickAdd";
import OfflineBanner from "./OfflineBanner";
import QuickAddDialog from "./QuickAddDialog";
import Sidebar from "./Sidebar";
import TaskModalHost from "./TaskModalHost";
import ToastHost from "./ToastHost";
import ViewportHeal from "./ViewportHeal";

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
          <OfflineBanner />
          {children}
        </div>
      </main>
      <MobileNav />
      <CaptureFab />
      <MobileQuickAdd />
      <QuickAddDialog />
      <ToastHost />
      <TaskModalHost />
    </div>
  );
}
