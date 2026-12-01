"use client";

import type { CastMember } from "@imagineer/director";
import type { Voice } from "@imagineer/voice";
import { useEffect, useState, useTransition } from "react";
import { Select } from "@/components/ui/select";
import type { VoiceConnectionOption } from "@/lib/voice/service";
import { listVoicesAction } from "../../projects/voice-actions";
import { OpForm, type SessionRef } from "./op-form";

/** Assigns a Voice Engine voice to each speaker. Voices are used when the storyboard is approved. */
export function CastSection({
  session,
  cast,
  connections,
  canEdit,
}: {
  session: SessionRef;
  cast: CastMember[];
  connections: VoiceConnectionOption[];
  canEdit: boolean;
}) {
  if (!cast.length)
    return (
      <p className="text-sm text-subtle">Speakers appear here once the storyboard has narration.</p>
    );
  return (
    <ul className="flex flex-col gap-3">
      {cast.map((member) => (
        <CastRow
          key={member.speaker}
          session={session}
          member={member}
          connections={connections}
          canEdit={canEdit}
        />
      ))}
    </ul>
  );
}

function CastRow({
  session,
  member,
  connections,
  canEdit,
}: {
  session: SessionRef;
  member: CastMember;
  connections: VoiceConnectionOption[];
  canEdit: boolean;
}) {
  const [connectionId, setConnectionId] = useState(
    member.voice?.connectionId ?? connections[0]?.id ?? "",
  );
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voiceId, setVoiceId] = useState(member.voice?.voiceId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();
  const connection = connections.find((c) => c.id === connectionId);

  useEffect(() => {
    if (!connectionId || !canEdit) return;
    start(async () => {
      const result = await listVoicesAction(connectionId);
      const list = result.voices ?? [];
      setVoices(list);
      setError(result.error ?? null);
      setVoiceId((current) =>
        list.some((v) => v.id === current)
          ? current
          : (list.find((v) =>
              member.voiceStyle === "neutral" ? true : v.gender === member.voiceStyle,
            )?.id ??
            list[0]?.id ??
            ""),
      );
    });
  }, [connectionId, canEdit, member.voiceStyle]);

  const voice = voices.find((v) => v.id === voiceId);
  return (
    <li
      className="rounded-md border border-border bg-surface-raised p-3"
      aria-label={`Cast: ${member.speaker}`}
    >
      <p className="text-sm font-medium">
        {member.speaker}
        <span className="ml-2 text-xs font-normal text-subtle">
          {member.description ?? member.voiceStyle}
        </span>
      </p>
      <p className="mt-0.5 text-xs text-muted">
        {member.voice
          ? `Voice: ${member.voice.voiceName ?? member.voice.voiceId}`
          : "No voice assigned"}
      </p>
      {canEdit && connections.length > 0 && (
        <OpForm
          session={session}
          op="set_voice"
          fields={{
            speaker: member.speaker,
            voiceName: voice?.name ?? "",
            modelId: connection?.defaultModelId ?? "",
          }}
          label="Assign voice"
          className="mt-2"
          disabled={!voiceId}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <Select
              name="connectionId"
              aria-label={`Voice provider for ${member.speaker}`}
              value={connectionId}
              onChange={(e) => setConnectionId(e.target.value)}
            >
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
            <Select
              name="voiceId"
              aria-label={`Voice for ${member.speaker}`}
              value={voiceId}
              onChange={(e) => setVoiceId(e.target.value)}
              disabled={loading || !voices.length}
            >
              {loading && <option>Loading…</option>}
              {voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          </div>
          {error && <p className="text-xs text-danger">{error}</p>}
        </OpForm>
      )}
    </li>
  );
}
