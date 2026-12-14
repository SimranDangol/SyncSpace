"use client";

import dynamic from "next/dynamic";

const Editor = dynamic(() => import("./Editor"), {
  ssr: false,
  loading: () => (
    <main className="workspace">
      <div className="editor-loading" role="status">
        Preparing your shared document…
      </div>
    </main>
  ),
});

export default function EditorLoader({
  token,
  userId,
  onSessionExpired,
}: {
  token: string;
  userId: string;
  onSessionExpired: () => void;
}) {
  return <Editor token={token} userId={userId} onSessionExpired={onSessionExpired} />;
}
