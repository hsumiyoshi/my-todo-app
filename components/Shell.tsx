import CommandPalette from "./CommandPalette";
import KeyNav from "./KeyNav";
import MobileNav from "./MobileNav";
import MobileQuickAdd from "./MobileQuickAdd";
import Sidebar from "./Sidebar";

export default function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <KeyNav />
      <CommandPalette />
      <Sidebar />
      <main className="content">
        <div className="content-inner">{children}</div>
      </main>
      <MobileNav />
      <MobileQuickAdd />
    </div>
  );
}
