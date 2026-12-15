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
  documentName,
  documentTitle,
  currentUserName,
  onBackToWorkspace,
  onSwitchUser,
  onSessionExpired,
}: {
  token: string;
  userId: string;
  documentName?: string;
  documentTitle?: string;
  currentUserName?: string;
  onBackToWorkspace?: () => void;
  onSwitchUser?: () => void;
  onSessionExpired: () => void;
}) {
  return (
    <Editor
      token={token}
      userId={userId}
      documentName={documentName}
      documentTitle={documentTitle}
      currentUserName={currentUserName}
      onBackToWorkspace={onBackToWorkspace}
      onSwitchUser={onSwitchUser}
      onSessionExpired={onSessionExpired}
    />
  );
}
