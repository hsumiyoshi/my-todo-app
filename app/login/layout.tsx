// ログイン画面は前もって作り置きしない。作り置きが前の版のJSを指したまま残ると、画面が開けなくなるため
export const dynamic = "force-dynamic";

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
