import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import CaptureView from "@/components/CaptureView";

export const dynamic = "force-dynamic";

/** 写真から取り込む(#239) */
export default async function CapturePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <CaptureView />
    </Shell>
  );
}
