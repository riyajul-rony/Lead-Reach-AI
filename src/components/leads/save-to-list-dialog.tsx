"use client";

import React, { useEffect, useState } from "react";
import { FolderPlus, ListPlus, AlertTriangle } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";

export interface LeadListItem {
  id: string;
  name: string;
  memberCount: number;
  created_at?: string;
  updated_at?: string;
}

export interface SaveToListResult {
  list: LeadListItem;
  addedCount: number;
  alreadyInListCount: number;
  totalProcessed: number;
}

export interface SaveToListDialogProps {
  open: boolean;
  onClose: () => void;
  leadIds?: string[];
  searchId?: string | null;
  leadCountLabel?: number;
  initialLists?: LeadListItem[];
  onSaved?: (result: SaveToListResult) => void;
}

export function SaveToListDialog({
  open,
  onClose,
  leadIds,
  searchId,
  leadCountLabel,
  initialLists,
  onSaved,
}: SaveToListDialogProps) {
  const [lists, setLists] = useState<LeadListItem[]>(initialLists ?? []);
  const [loadingLists, setLoadingLists] = useState(false);
  const [mode, setMode] = useState<"existing" | "new">(
    (initialLists?.length ?? 0) > 0 ? "existing" : "new"
  );
  const [selectedListId, setSelectedListId] = useState<string>(
    initialLists?.[0]?.id ?? ""
  );
  const [newListName, setNewListName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNewListName("");
    let cancelled = false;
    setLoadingLists(true);
    fetch("/api/v1/leads/lists")
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(json?.error || "Failed to load lead lists.");
        }
        return (json?.data?.lists ?? []) as LeadListItem[];
      })
      .then((fetched) => {
        if (cancelled) return;
        setLists(fetched);
        if (fetched.length > 0) {
          setSelectedListId((prev) =>
            prev && fetched.some((l) => l.id === prev) ? prev : fetched[0].id
          );
          setMode("existing");
        } else {
          setSelectedListId("");
          setMode("new");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load lead lists.");
      })
      .finally(() => {
        if (!cancelled) setLoadingLists(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const effectiveLeadIds = (leadIds ?? []).filter(Boolean);
  const targetCount =
    typeof leadCountLabel === "number"
      ? leadCountLabel
      : effectiveLeadIds.length;
  const exceedsLimit = effectiveLeadIds.length > 500;

  async function handleConfirm() {
    setError(null);

    if (effectiveLeadIds.length === 0 && !searchId) {
      setError("No saved leads found to add to a list.");
      return;
    }

    if (exceedsLimit) {
      setError("You can save at most 500 leads per request.");
      return;
    }

    if (mode === "new") {
      const trimmed = newListName.trim();
      if (!trimmed) {
        setError("Please enter a list name.");
        return;
      }
      if (trimmed.length > 80) {
        setError("List name must be 80 characters or fewer.");
        return;
      }
    } else if (!selectedListId) {
      setError("Please select a list.");
      return;
    }

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {};
      if (mode === "new") {
        payload.createListName = newListName.trim();
      } else {
        payload.listId = selectedListId;
      }
      if (effectiveLeadIds.length > 0) {
        payload.leadIds = effectiveLeadIds;
      } else if (searchId) {
        payload.searchId = searchId;
      }

      const res = await fetch("/api/v1/leads/lists/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error || `Failed to save leads (${res.status}).`);
      }

      const result = json?.data as SaveToListResult;
      if (result) {
        onSaved?.(result);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save leads to list.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title="Save leads to list"
      description={
        targetCount > 0
          ? `Group ${targetCount} lead${targetCount === 1 ? "" : "s"} into an existing or new list without duplicating lead records.`
          : "Group these search results into an existing or new list."
      }
      confirmLabel={mode === "new" ? "Create list & Save" : "Save to list"}
      cancelLabel="Cancel"
      onConfirm={handleConfirm}
      loading={submitting}
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={lists.length === 0 && !loadingLists}
            onClick={() => {
              setMode("existing");
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              mode === "existing"
                ? "border-primary bg-primary/10 text-text"
                : "border-border bg-bg-subtle text-text-muted hover:text-text"
            }`}
          >
            <FolderPlus size={13} />
            Existing list ({lists.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("new");
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
              mode === "new"
                ? "border-primary bg-primary/10 text-text"
                : "border-border bg-bg-subtle text-text-muted hover:text-text"
            }`}
          >
            <ListPlus size={13} />
            Create new list
          </button>
        </div>

        {mode === "existing" ? (
          <div>
            <label className="mb-1 block text-xs font-medium text-text-muted">
              Select list
            </label>
            {loadingLists ? (
              <p className="text-xs text-text-muted">Loading lists...</p>
            ) : (
              <select
                value={selectedListId}
                onChange={(e) => setSelectedListId(e.target.value)}
                className="input w-full text-sm"
                aria-label="Select destination list"
              >
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.memberCount} lead{l.memberCount === 1 ? "" : "s"})
                  </option>
                ))}
              </select>
            )}
          </div>
        ) : (
          <div>
            <label className="mb-1 block text-xs font-medium text-text-muted">
              New list name
            </label>
            <input
              type="text"
              value={newListName}
              onChange={(e) => setNewListName(e.target.value)}
              placeholder="e.g. TEST_GENERATED or Austin Dentists"
              maxLength={80}
              className="input w-full text-sm"
              aria-label="New list name"
            />
            <p className="mt-1 text-[11px] text-text-subtle">
              Must be unique among your lists (1–80 characters).
            </p>
          </div>
        )}

        {exceedsLimit && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              Maximum 500 leads can be saved per request ({effectiveLeadIds.length} selected).
              Narrow your selection before saving.
            </span>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </div>
        )}
      </div>
    </Dialog>
  );
}
