"use client";

import { isWorkspaceRole, ROLE_LABELS } from "@imagineer/shared";
import { Check, Copy, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { revokeInviteAction, type TeamActionState } from "../actions";

export interface Invite {
  id: string;
  email: string;
  role: string;
  token: string;
  expiresAt: string;
}

export function InvitesList({ invites, canManage }: { invites: Invite[]; canManage: boolean }) {
  if (invites.length === 0) return null;

  return (
    <ul className="divide-y divide-border">
      {invites.map((invite) => (
        <InviteRow key={invite.id} invite={invite} canManage={canManage} />
      ))}
    </ul>
  );
}

function InviteRow({ invite, canManage }: { invite: Invite; canManage: boolean }) {
  const label = isWorkspaceRole(invite.role) ? ROLE_LABELS[invite.role] : invite.role;

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <div className="min-w-0">
        <p className="truncate font-medium">{invite.email}</p>
        <p className="text-xs text-subtle">
          {label} · expires {formatDate(invite.expiresAt)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <CopyLink token={invite.token} />
        {canManage && <RevokeButton id={invite.id} />}
      </div>
    </li>
  );
}

function CopyLink({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    const url = `${window.location.origin}/invite/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable (insecure context); leave the button as-is.
    }
  };

  return (
    <Button type="button" variant="ghost" size="sm" onClick={copy}>
      {copied ? (
        <Check className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Copy className="h-4 w-4" aria-hidden="true" />
      )}
      {copied ? "Copied" : "Copy link"}
    </Button>
  );
}

function RevokeButton({ id }: { id: string }) {
  const [state, action, pending] = useActionState<TeamActionState, FormData>(
    revokeInviteAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending} aria-label="Revoke invite">
        <Trash2 className="h-4 w-4" aria-hidden="true" />
        {pending ? "Revoking…" : "Revoke"}
      </Button>
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
    </form>
  );
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return isNaN(date.getTime()) ? "soon" : date.toLocaleDateString();
}
