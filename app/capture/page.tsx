import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import CaptureView from "@/components/CaptureView";

export const dynamic = "force-dynamic";

/** 写真・声で取り込む(#239・#246)。?mode=voice で「話して入れる」側を開く */
export default async function CapturePage({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  if (!(await isUiAuthenticated())) redirect("/login");
  const { mode } = await searchParams;
  return (
    <Shell>
      <CaptureView initialMode={mode === "voice" ? "voice" : mode === "photo" ? "photo" : undefined} />
    </Shell>
  );
}
