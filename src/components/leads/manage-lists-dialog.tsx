"use client";

import React, { useEffect, useState } from "react";
import { Pencil, Trash2, Check, X, Plus, FolderOpen } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { LeadListItem } from "./save-to-list-dialog";

export interface ManageListsDialogProps {
  open: boolean;
  onClose: () => void;
  initialLists?: LeadListItem[];
  onListsChanged?: (lists: LeadListItem[]) => void;
}

export function ManageListsDialog({
  open,
  onClose,
  initialLists,
  onListsChanged,
}: ManageListsDialogProps) {
  const [lists, setLists] = useState<LeadListItem[]>(initialLists ?? []);
  const [loading, setLoading] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setEditingId(null);
    setConfirmDeleteId(null);
    let cancelled = false;
    setLoading(true);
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
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load lead lists.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  function applyLists(next: LeadListItem[]) {
    setLists(next);
    onListsChanged?.(next);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("Please enter a list name.");
      return;
    }
    if (trimmed.length > 80) {
      setError("List name must be 80 characters or fewer.");
      return;
    }

    setCreating(true);
    try {
      const res = await fetch("/api/v1/leads/lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error || `Failed to create list (${res.status}).`);
      }
      const created = json?.data?.list as LeadListItem | undefined;
      if (created) {
        applyLists([created, ...lists]);
        setNewName("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create list.");
    } finally {
      setCreating(false);
    }
  }

  async function handleRename(id: string) {
    setError(null);
    const trimmed = editingName.trim();
    if (!trimmed) {
      setError("List name cannot be empty.");
      return;
    }
    if (trimmed.length > 80) {
      setError("List name must be 80 characters or fewer.");
      return;
    }

    setSavingEdit(true);
    try {
      const res = await fetch(`/api/v1/leads/lists/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error || `Failed to rename list (${res.status}).`);
      }
      const updated = json?.data?.list as LeadListItem | undefined;
      if (updated) {
        applyLists(lists.map((item) => (item.id === id ? updated : item)));
      }
      setEditingId(null);
      setEditingName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rename list.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    setDeletingId(id);
    try {
      const res = await fetch(`/api/v1/leads/lists/${id}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error || `Failed to delete list (${res.status}).`);
      }
      applyLists(lists.filter((item) => item.id !== id));
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete list.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Manage lead lists"
      description="Create, rename, or delete named lists. Deleting a list removes only the grouping — your leads stay in Gathered Leads."
      cancelLabel="Done"
    >
      <div className="space-y-4">
        <form onSubmit={handleCreate} className="flex items-center gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New list name (e.g. TEST_GENERATED)"
            maxLength={80}
            className="input flex-1 text-sm"
            aria-label="Create new list name"
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={creating}
            leftIcon={<Plus size={13} />}
          >
            Create
          </Button>
        </form>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </div>
        )}

        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {loading ? (
            <p className="py-4 text-center text-xs text-text-muted">Loading lists...</p>
          ) : lists.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-6 text-center">
              <FolderOpen size={20} className="mb-1.5 text-text-subtle" />
              <p className="text-xs font-medium text-text">No lead lists yet</p>
              <p className="text-[11px] text-text-muted">
                Create a list above or save leads directly from a finder run.
              </p>
            </div>
          ) : (
            lists.map((list) => {
              const isEditing = editingId === list.id;
              const isConfirmingDelete = confirmDeleteId === list.id;
              const isDeleting = deletingId === list.id;

              return (
                <div
                  key={list.id}
                  className="rounded-lg border border-border bg-bg-subtle p-2.5"
                >
                  {isEditing ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        maxLength={80}
                        className="input h-8 flex-1 text-xs"
                        aria-label={`Rename list ${list.name}`}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        loading={savingEdit}
                        onClick={() => handleRename(list.id)}
                        leftIcon={<Check size={12} />}
                      >
                        Save
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={savingEdit}
                        onClick={() => {
                          setEditingId(null);
                          setEditingName("");
                        }}
                        leftIcon={<X size={12} />}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-text">
                          {list.name}
                        </div>
                        <div className="text-[11px] text-text-muted">
                          {list.memberCount} lead{list.memberCount === 1 ? "" : "s"}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setEditingId(list.id);
                            setEditingName(list.name);
                          }}
                          leftIcon={<Pencil size={12} />}
                        >
                          Rename
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-red-400 hover:text-red-300"
                          onClick={() => setConfirmDeleteId(isConfirmingDelete ? null : list.id)}
                          leftIcon={<Trash2 size={12} />}
                        >
                          Delete
                        </Button>
                      </div>
                    </div>
                  )}

                  {isConfirmingDelete && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-300">
                      <span>
                        Delete list &ldquo;{list.name}&rdquo;? Leads remain in Gathered Leads.
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          loading={isDeleting}
                          onClick={() => handleDelete(list.id)}
                        >
                          Confirm delete
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </Dialog>
  );
}
