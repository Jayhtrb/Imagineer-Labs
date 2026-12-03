"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import {
  changePasswordAction,
  createWorkspaceAction,
  renameWorkspaceAction,
  updateProfileAction,
  type SettingsActionState,
} from "../actions";

export function SettingsForms({
  workspaceName,
  profileName,
}: {
  workspaceName: string;
  profileName: string;
}) {
  return (
    <>
      <RenameWorkspaceForm workspaceName={workspaceName} />
      <CreateWorkspaceForm />
      <ProfileForm profileName={profileName} />
      <ChangePasswordForm />
    </>
  );
}

function RenameWorkspaceForm({ workspaceName }: { workspaceName: string }) {
  const [state, action, pending] = useActionState<SettingsActionState, FormData>(
    renameWorkspaceAction,
    {},
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Rename workspace</CardTitle>
        <CardDescription>Update the name shown across your studio.</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="rename-name">Workspace name</Label>
            <Input
              id="rename-name"
              name="name"
              required
              maxLength={80}
              defaultValue={workspaceName}
            />
          </div>
          <FormFeedback state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save name"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function CreateWorkspaceForm() {
  const [state, action, pending] = useActionState<SettingsActionState, FormData>(
    createWorkspaceAction,
    {},
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Create a workspace</CardTitle>
        <CardDescription>Start a separate studio. You&apos;ll be its owner.</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-name">Workspace name</Label>
            <Input
              id="create-name"
              name="name"
              required
              maxLength={80}
              placeholder="Client X studio"
            />
          </div>
          <FormFeedback state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {pending ? "Creating…" : "Create workspace"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function ProfileForm({ profileName }: { profileName: string }) {
  const [state, action, pending] = useActionState<SettingsActionState, FormData>(
    updateProfileAction,
    {},
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile</CardTitle>
        <CardDescription>How your name appears to teammates.</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="profile-name">Display name</Label>
            <Input
              id="profile-name"
              name="fullName"
              required
              maxLength={120}
              defaultValue={profileName}
            />
          </div>
          <FormFeedback state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save name"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function ChangePasswordForm() {
  const [state, action, pending] = useActionState<SettingsActionState, FormData>(
    changePasswordAction,
    {},
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Change password</CardTitle>
        <CardDescription>Set a new password for signing in.</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pw-new">New password</Label>
            <Input
              id="pw-new"
              name="password"
              type="password"
              minLength={8}
              autoComplete="new-password"
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pw-confirm">Confirm password</Label>
            <Input
              id="pw-confirm"
              name="confirm"
              type="password"
              minLength={8}
              autoComplete="new-password"
              required
            />
          </div>
          <FormFeedback state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Update password"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
