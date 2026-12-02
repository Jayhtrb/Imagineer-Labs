"use client";

import { isWorkspaceRole, ROLE_LABELS } from "@imagineer/shared";
import { useActionState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { changeMemberRoleAction, removeMemberAction, type TeamActionState } from "../actions";

export interface Member {
  user_id: string;
  role: string;
  name: string;
}

/** Roles an admin may assign from this row (owners are never assignable here). */
const ROLE_OPTIONS = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
];

export function MemberRow({
  member,
  canManage,
  isSelf,
}: {
  member: Member;
  canManage: boolean;
  isSelf: boolean;
}) {
  // Owners keep a read-only badge; you manage your own membership separately.
  const manageable = canManage && !isSelf && member.role !== "owner";
  const label = isWorkspaceRole(member.role) ? ROLE_LABELS[member.role] : member.role;

  return (
    <li className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
      <span className="truncate font-medium">
        {member.name}
        {isSelf && <span className="ml-2 text-xs text-subtle">(you)</span>}
      </span>
      {manageable ? (
        <div className="flex items-center gap-2">
          <RoleSelect userId={member.user_id} role={member.role} />
          <RemoveButton userId={member.user_id} />
        </div>
      ) : (
        <Badge tone={member.role === "owner" ? "orange" : "purple"}>{label}</Badge>
      )}
    </li>
  );
}

function RoleSelect({ userId, role }: { userId: string; role: string }) {
  const [state, action] = useActionState<TeamActionState, FormData>(changeMemberRoleAction, {});

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="userId" value={userId} />
      <Select
        name="role"
        defaultValue={ROLE_OPTIONS.some((o) => o.value === role) ? role : "member"}
        aria-label="Change member role"
        className="h-8 w-auto"
        onChange={(event) => event.currentTarget.form?.requestSubmit()}
      >
        {ROLE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
    </form>
  );
}

function RemoveButton({ userId }: { userId: string }) {
  const [state, action, pending] = useActionState<TeamActionState, FormData>(
    removeMemberAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" variant="danger" size="sm" disabled={pending}>
        {pending ? "Removing…" : "Remove"}
      </Button>
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
    </form>
  );
}
