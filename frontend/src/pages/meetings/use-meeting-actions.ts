import { useState } from "react";
import { api } from "./kit";
import { draftBody, readConflict, type Draft, type GuestLink, type Meeting } from "./meetings";
import type { LinkForm, RoomForm } from "./MeetingsAdmin";
import type { MeetingFile } from "./MeetingsDialogs";
import type { LogEntry } from "./use-admin-tab-data";
import type { MeetingDialogs } from "./use-meeting-dialogs";
import { errorMessage } from "./use-toast";

type SaveScope = "one" | "following";

export type MeetingActions = {
  saving: boolean;
  save: (draft: Draft, isNew: boolean, scope?: SaveScope) => Promise<void>;
  act: (m: Meeting, what: "start" | "end" | "cancel", scope?: SaveScope) => Promise<void>;
  openMeeting: (m: Meeting, x: number, y: number) => Promise<void>;
  saveRoom: (formValues: RoomForm) => Promise<void>;
  saveLink: (linkForm: LinkForm) => Promise<void>;
  toggleLink: (link: GuestLink) => Promise<void>;
};

export function useMeetingActions(dialogs: MeetingDialogs, flash: (text: string) => void, showError: (error: unknown) => void, reload: () => void): MeetingActions {
  const { pendingFiles, setPendingFiles, setQuick, setEditor, setConflict, setDetail, setRoomEdit, setLinkEdit, setDialogError } = dialogs;
  const [saving, setSaving] = useState(false);

  const uploadFiles = async (meetingId: number) => {
    if (!pendingFiles.length) return;
    const form = new FormData();
    for (const file of pendingFiles) form.append("files", file, file.name);
    await api.postForm(`/api/meetings/meetings/${meetingId}/files`, form);
    setPendingFiles([]);
  };

  const runSave = async (task: () => Promise<void>, handleError: (error: unknown) => void = showError) => {
    setSaving(true);
    try {
      await task();
    } catch (error) {
      handleError(error);
    } finally {
      setSaving(false);
    }
  };

  const save = (draft: Draft, isNew: boolean, scope: SaveScope = "one") => runSave(async () => {
    if (isNew) {
      const result = await api.post<{ ids: number[]; created: number; skipped: number; meetError: string | null }>("/api/meetings/meetings", draftBody(draft));
      if (result.ids[0]) await uploadFiles(result.ids[0]).catch((error) => flash(`Booked, but the files did not upload: ${errorMessage(error)}`));
      if (result.meetError) flash(`Booked, but Google Meet made no link: ${result.meetError} Open the meeting to paste one.`);
      else flash(result.created > 1 ? `Booked ${result.created} meetings${result.skipped ? `; ${result.skipped} skipped because a room or person was busy` : ""}` : `Booked ${draft.title || "(No title)"}`);
    } else {
      const result = await api.patch<{ changed: number; skipped: number; meetError: string | null }>(`/api/meetings/meetings/${draft.id}`, { ...draftBody(draft), scope });
      if (draft.id) await uploadFiles(draft.id).catch((error) => flash(`Saved, but the files did not upload: ${errorMessage(error)}`));
      if (result.meetError) flash(`Saved, but Google Meet made no link: ${result.meetError} Paste one instead.`);
      else flash(result.skipped ? `Saved ${result.changed}; ${result.skipped} later meetings kept their time because someone was busy` : `Saved ${draft.title}`);
    }
    setQuick(null);
    setEditor(null);
    setConflict(null);
    reload();
  }, (error) => {
    const conflictReply = readConflict(error);
    if (conflictReply) setConflict({ reply: conflictReply, draft, isNew });
    else showError(error);
  });

  const act = (m: Meeting, what: "start" | "end" | "cancel", scope: SaveScope = "one") => runSave(async () => {
    await api.post(`/api/meetings/meetings/${m.id}/${what}`, what === "cancel" ? { scope } : {});
    flash(what === "start" ? `Started ${m.title}` : what === "end" ? `Ended ${m.title}. The room is free from now.` : `Cancelled ${m.title}. Everyone in it was told.`);
    setDetail(null);
    reload();
  });

  const openMeeting = async (m: Meeting, x: number, y: number) => {
    setDetail({ m, x, y, history: null, files: [] });
    try {
      const r = await api.get<{ meeting: Meeting; history: LogEntry[]; files: MeetingFile[] }>(`/api/meetings/meetings/${m.id}`);
      setDetail((cur) => (cur && cur.m.id === m.id ? { ...cur, m: r.meeting, history: r.history, files: r.files } : cur));
    } catch { /* the popover still shows what the calendar had */ }
  };

  const saveRoom = (formValues: RoomForm) => {
    setDialogError(null);
    return runSave(async () => {
      const body = { name: formValues.name, location: formValues.location, address: formValues.address, floor: formValues.floor, seats: formValues.seats, equipment: formValues.equipment, days: formValues.days, openFrom: formValues.openFrom, openTo: formValues.openTo, color: formValues.color, bufferMin: formValues.bufferMin, maxHours: formValues.maxHours, advanceDays: formValues.advanceDays, active: formValues.active, closures: formValues.closures };
      if (formValues.id) await api.patch(`/api/meetings/rooms/${formValues.id}`, body); else await api.post("/api/meetings/rooms", body);
      flash(`Saved room ${formValues.name}`);
      setRoomEdit(null);
      reload();
    }, (error) => setDialogError(errorMessage(error)));
  };
  const saveLink = (linkForm: LinkForm) => {
    setDialogError(null);
    return runSave(async () => {
      await api.post("/api/meetings/links", linkForm);
      flash("Link created. Copy it from the list below.");
      setLinkEdit(false);
      reload();
    }, (error) => setDialogError(errorMessage(error)));
  };
  const toggleLink = async (link: GuestLink) => {
    try { await api.patch(`/api/meetings/links/${link.id}`, { active: !link.active }); reload(); } catch (e) { showError(e); }
  };

  return { saving, save, act, openMeeting, saveRoom, saveLink, toggleLink };
}
