import KeyNav from "./KeyNav";
import MobileNav from "./MobileNav";
import Sidebar from "./Sidebar";

export default function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <KeyNav />
      <Sidebar />
      <main className="content">
        <div className="content-inner">{children}</div>
      </main>
      <MobileNav />
    </div>
  );
}
