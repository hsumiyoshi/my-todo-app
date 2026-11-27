import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import TradeView from "@/components/TradeView";

export const dynamic = "force-dynamic";

/** トレードの記録と振り返り(#892)。二人三脚のサーバーを、開くたびに読む(lib/trade) */
export default async function TradePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <TradeView />
    </Shell>
  );
}
